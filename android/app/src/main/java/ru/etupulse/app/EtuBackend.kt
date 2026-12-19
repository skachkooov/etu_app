package ru.etupulse.app

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.text.Html
import android.util.Base64
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStreamReader
import java.net.CookieManager
import java.net.CookiePolicy
import java.net.HttpURLConnection
import java.net.ProtocolException
import java.net.URI
import java.net.URL
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.util.concurrent.ConcurrentHashMap

class EtuBackend(
    private val context: Context,
    private val requestNotifPermission: (() -> Unit)? = null
) {

    companion object {
        private const val MOBILE_BASE = "https://digital.etu.ru/api/mobile"
        private const val DIGITAL_GENERAL_BASE = "https://digital.etu.ru/api/general"
        private const val ATTENDANCE_BASE = "https://digital.etu.ru/attendance/api"
        private const val ID_BASE = "https://api.id.etu.ru"
        private const val ID_PORTAL_BASE = "https://api.id.etu.ru/portal"
        private const val LK_BASE = "https://lk.etu.ru"
        private const val CANTEEN_MAIN_URL = "http://latte.tvstend.ru/reklama"
        private const val CANTEEN_DRINKS_URL = "http://latte.tvstend.ru/china4"
        private const val CACHE_TTL_MS = 300_000L
        private const val GROUP_STATS_TTL_MS = 60_000L
        private const val CANTEEN_TTL_MS = 1_800_000L
        private const val RELEASES_LATEST_URL = "https://github.com/skachkooov/etu_app/releases/latest"
        private const val RELEASES_BASE_URL = "https://github.com/skachkooov/etu_app/releases"
        private const val UPDATE_TTL_MS = 6L * 60L * 60L * 1000L
        private val COOKIE_TOKEN_REGEX = Regex("^[A-Za-z0-9._~:/+%=-]+$")
        private val RELEASE_TAG_REGEX = Regex("/releases/tag/(v?\\d+\\.\\d+\\.\\d+(?:[-+.\\w]*)?)")
    }

    @Volatile
    private var updateCache: Pair<Long, String>? = null

    private fun isValidCookieToken(raw: String): Boolean =
        raw.isNotEmpty() && raw.length <= 4096 && COOKIE_TOKEN_REGEX.matches(raw)

    private fun isAllowedHttpsUrl(rawUrl: String?, expectedHost: String): Boolean {
        if (rawUrl.isNullOrBlank() || rawUrl.any { it == '\r' || it == '\n' || it == '\u0000' }) return false
        return runCatching {
            val u = URI(rawUrl)
            u.scheme.equals("https", true) &&
                u.host?.equals(expectedHost, true) == true &&
                (u.port == -1 || u.port == 443) &&
                u.userInfo.isNullOrEmpty()
        }.getOrDefault(false)
    }

    private fun sha256Hex(value: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(value.toByteArray(StandardCharsets.UTF_8))
        return buildString(digest.size * 2) {
            for (b in digest) {
                append(String.format("%02x", b))
            }
        }
    }

    private fun parseVersionParts(raw: String): List<Int> =
        Regex("\\d+").findAll(raw).mapNotNull { it.value.toIntOrNull() }.take(4).toList()

    private fun isNewerVersion(latest: String, current: String): Boolean {
        val lt = parseVersionParts(latest)
        val ct = parseVersionParts(current)
        if (lt.isEmpty() || ct.isEmpty()) return false
        val maxLen = maxOf(lt.size, ct.size)
        for (i in 0 until maxLen) {
            val l = lt.getOrElse(i) { 0 }
            val c = ct.getOrElse(i) { 0 }
            if (l != c) return l > c
        }
        return false
    }

    private fun checkAppUpdate(force: Boolean): String {
        val now = System.currentTimeMillis()
        val cached = updateCache
        if (!force && cached != null && (now - cached.first) < UPDATE_TTL_MS) {
            return cached.second
        }
        val current = runCatching {
            context.packageManager.getPackageInfo(context.packageName, 0).versionName.orEmpty().trimStart('v', 'V')
        }.getOrDefault("")
        var latest = ""
        var releaseUrl = "$RELEASES_BASE_URL/latest"
        runCatching {
            val res = httpCall(
                method = "HEAD",
                url = RELEASES_LATEST_URL,
                headers = mapOf("User-Agent" to "EtuPulse-Android/1.0"),
                followRedirects = false
            )
            val loc = res.location.orEmpty()
            val m = RELEASE_TAG_REGEX.find(loc)
            if (m != null) {
                val tag = m.groupValues[1]
                latest = tag.trimStart('v', 'V')
                releaseUrl = "$RELEASES_BASE_URL/tag/$tag"
            }
        }
        val hasUpdate = latest.isNotEmpty() && current.isNotEmpty() && isNewerVersion(latest, current)
        val tagPart = if (latest.isNotEmpty()) "v$latest" else ""
        val json = JSONObject().apply {
            put("currentVersion", current)
            put("latestVersion", latest.ifEmpty { current })
            put("hasUpdate", hasUpdate)
            put("releaseUrl", releaseUrl)
            put("apkUrl", if (tagPart.isNotEmpty()) "$RELEASES_BASE_URL/download/$tagPart/EtuPulse.apk" else "")
            put("ipaUrl", if (tagPart.isNotEmpty()) "$RELEASES_BASE_URL/download/$tagPart/EtuPulse.ipa" else "")
            put("checkedAt", Instant.now().toString())
        }.toString()
        if (latest.isNotEmpty()) {
            updateCache = now to json
        }
        return json
    }

    private val secureStore = SecureStore(context)
    private val nativeStore = NativeScheduleStore(context)
    private val publicCache = ConcurrentHashMap<String, Pair<Long, String>>()
    private val groupStatsCache = ConcurrentHashMap<String, Pair<Long, String>>()
    @Volatile
    private var canteenCache: Pair<Long, String>? = null

    private var attCookie: String?
        get() = secureStore.get("att_cookie")
        set(value) {
            secureStore.set("att_cookie", value)
        }

    private var lkCookie: String?
        get() = secureStore.get("lk_cookie")
        set(value) {
            secureStore.set("lk_cookie", value)
        }

    fun handle(method: String, rawUrl: String, bodyStr: String): Pair<Int, String> {
        return try {
            val uri = Uri.parse(rawUrl)
            val path = uri.path ?: rawUrl
            val m = method.uppercase()

            when {
                path == "/api/info" && m == "GET" ->
                    200 to """{"ips":[],"port":0,"native":true}"""

                path == "/api/public/semester" && m == "GET" ->
                    200 to cachedPublicGet("semester", "$MOBILE_BASE/semester")

                path == "/api/public/groups" && m == "GET" ->
                    200 to cachedPublicGet("groups", "$MOBILE_BASE/groups")

                path == "/api/public/schedule" && m == "GET" -> {
                    val grp = uri.getQueryParameter("group")?.trim().orEmpty()
                    if (grp.isEmpty()) return 400 to errJson("Не указана группа")
                    val enc = URLEncoder.encode(grp, "UTF-8")
                    200 to cachedPublicGet("sched:$grp", "$MOBILE_BASE/schedule?groupNumber=$enc")
                }

                path == "/api/public/exam" && m == "GET" -> {
                    val grp = uri.getQueryParameter("group")?.trim().orEmpty()
                    if (grp.isEmpty()) return 400 to errJson("Не указана группа")
                    val enc = URLEncoder.encode(grp, "UTF-8")
                    200 to cachedPublicGet("exam:$grp", "$MOBILE_BASE/exam?groupNumber=$enc")
                }

                path == "/api/public/teachers" && m == "GET" ->
                    200 to cachedPublicGet(
                        "teachers",
                        "$DIGITAL_GENERAL_BASE/dicts/teachers?showOnlyHavingLessons=true&semesterSeasonId=current"
                    )

                path == "/api/public/teacher-schedule" && m == "GET" -> {
                    val tid = uri.getQueryParameter("teacherId")?.trim().orEmpty()
                    if (tid.isEmpty() || !tid.all { it.isDigit() }) {
                        return 400 to errJson("Не указан преподаватель")
                    }
                    val enc = URLEncoder.encode(tid, "UTF-8")
                    200 to cachedPublicGet("tsched:$tid", "$MOBILE_BASE/schedule?anyTeacherId=$enc")
                }

                path == "/api/public/free-rooms" && m == "GET" -> {
                    val dayRaw = uri.getQueryParameter("day")?.trim()?.ifEmpty { "0" } ?: "0"
                    val weekRaw = uri.getQueryParameter("week")?.trim()?.ifEmpty { "1" } ?: "1"
                    val dayIdx = dayRaw.toIntOrNull()
                    if (dayIdx == null || dayIdx !in 0..5) {
                        return 400 to errJson("Некорректный день")
                    }
                    val weekStr = if (weekRaw == "2") "2" else "1"
                    200 to buildFreeRooms(dayIdx, weekStr)
                }

                path == "/api/canteen/menu" && m == "GET" -> {
                    val force = uri.getQueryParameter("force") == "1"
                    200 to fetchCanteenMenu(force)
                }

                path == "/api/app/update" && m == "GET" -> {
                    val force = uri.getQueryParameter("refresh") == "1"
                    200 to checkAppUpdate(force)
                }

                path == "/api/auth/me" && m == "GET" -> {
                    val c = attCookie ?: return 401 to errJson("Не авторизован")
                    val raw = attendanceRequest("GET", "/auth/current-user", c)
                    val obj = JSONObject(raw)
                    if (!obj.has("user") || obj.isNull("user")) {
                        return 401 to errJson("Сессия недействительна")
                    }
                    obj.put("lkConnected", lkCookie != null)
                    200 to obj.toString()
                }

                path == "/api/auth/login" && m == "POST" -> {
                    val body = JSONObject(bodyStr.ifBlank { "{}" })
                    val email = body.optString("email", "").trim()
                    val password = body.optString("password", "")
                    if (email.isEmpty() || password.isEmpty()) {
                        return 400 to errJson("Введите почту/логин ETU ID и пароль.")
                    }
                    val (newAtt, newLk, userObj) = etuIdLogin(email, password)
                    attCookie = newAtt
                    lkCookie = newLk
                    nativeStore.resetLkBaseline()
                    val res = JSONObject()
                    res.put("user", userObj)
                    res.put("lkConnected", newLk != null)
                    200 to res.toString()
                }

                path == "/api/auth/cookie" && m == "POST" -> {
                    val body = JSONObject(bodyStr.ifBlank { "{}" })
                    var rawVal = body.optString("cookie", "").trim()
                    if (rawVal.startsWith("connect.digital-attendance=")) {
                        rawVal = rawVal.substringAfter("=").trim()
                    }
                    if (rawVal.isEmpty()) {
                        return 400 to errJson("Вставьте значение cookie connect.digital-attendance.")
                    }
                    if (!isValidCookieToken(rawVal)) {
                        return 400 to errJson("Некорректный формат cookie (уберите лишние символы и переносы строк).")
                    }
                    val raw = attendanceRequest("GET", "/auth/current-user", rawVal)
                    val obj = JSONObject(raw)
                    if (!obj.has("user") || obj.isNull("user")) {
                        return 401 to errJson("Cookie недействительна.")
                    }
                    attCookie = rawVal
                    val res = JSONObject()
                    res.put("user", obj.getJSONObject("user"))
                    res.put("lkConnected", lkCookie != null)
                    200 to res.toString()
                }

                path == "/api/auth/logout" && m == "POST" -> {
                    attCookie?.let { c ->
                        runCatching { attendanceRequest("GET", "/auth/logout", c) }
                    }
                    attCookie = null
                    lkCookie = null
                    nativeStore.resetLkBaseline()
                    200 to """{"ok":true}"""
                }

                path.startsWith("/api/native/") -> handleNative(m, path, bodyStr)

                path.startsWith("/api/lk/") -> handleLk(m, path, uri, bodyStr)

                path.startsWith("/api/attendance/") -> handleAttendance(m, path, uri, bodyStr)

                else -> 404 to errJson("Неизвестный маршрут")
            }
        } catch (e: UnauthorizedException) {
            401 to errJson(e.message ?: "Требуется авторизация")
        } catch (e: BadRequestException) {
            400 to errJson(e.message ?: "Некорректный запрос")
        } catch (e: Exception) {
            502 to errJson(e.message ?: "Ошибка сети")
        }
    }

    private fun handleAttendance(method: String, path: String, uri: Uri, bodyStr: String): Pair<Int, String> {
        val c = attCookie ?: return 401 to errJson("Требуется вход через ETU ID")

        if (path == "/api/attendance/check-in" && method == "GET") {
            val d = uri.getQueryParameter("date")?.trim().orEmpty()
            val suffix = if (d.isNotEmpty()) "?date=${URLEncoder.encode(d, "UTF-8")}" else ""
            return 200 to attendanceRequest("GET", "/schedule/check-in$suffix", c)
        }

        if (path.startsWith("/api/attendance/leader/")) {
            val lessonId = path.removePrefix("/api/attendance/leader/").trim('/')
            val encId = URLEncoder.encode(lessonId, "UTF-8")
            if (method == "GET") {
                val groupId = uri.getQueryParameter("groupId")?.trim().takeIf { !it.isNullOrEmpty() }
                return 200 to enrichLeaderStudents(c, lessonId, groupId)
            }
            if (method == "POST") {
                return 200 to attendanceRequest("POST", "/schedule/check-in/leader/$encId", c, bodyStr)
            }
        }

        if (path == "/api/attendance/leader-group" && method == "GET") {
            return 200 to attendanceRequest("GET", "/schedule/changes/leader/my-group", c)
        }

        if (path == "/api/attendance/leader-transfers") {
            when (method) {
                "GET" -> return 200 to attendanceRequest("GET", "/schedule/changes/leader", c)
                "DELETE" -> {
                    val existing = JSONArray(attendanceRequest("GET", "/schedule/changes/leader", c))
                    if (existing.length() > 0) {
                        val uid = existing.getJSONObject(0).getJSONObject("user").getInt("id")
                        val ids = JSONArray()
                        for (i in 0 until existing.length()) {
                            ids.put(existing.getJSONObject(i).get("lessonInstanceId").toString())
                        }
                        val payload = JSONObject().apply {
                            put("user", JSONObject().put("id", uid))
                            put("lessonInstanceId", ids)
                        }
                        attendanceRequest("DELETE", "/schedule/changes/leader", c, payload.toString())
                    }
                    return 200 to """{"ok":true}"""
                }
                "POST" -> {
                    val body = JSONObject(bodyStr.ifBlank { "{}" })
                    val userId = body.getInt("userId")
                    val startDate = LocalDate.parse(body.getString("startDate"))
                    val endDate = LocalDate.parse(body.getString("endDate"))
                    if (endDate.isBefore(startDate)) {
                        throw BadRequestException("Дата окончания раньше даты начала.")
                    }
                    val existing = JSONArray(attendanceRequest("GET", "/schedule/changes/leader", c))
                    if (existing.length() > 0) {
                        val oldUid = existing.getJSONObject(0).getJSONObject("user").getInt("id")
                        val oldIds = JSONArray()
                        for (i in 0 until existing.length()) {
                            oldIds.put(existing.getJSONObject(i).get("lessonInstanceId").toString())
                        }
                        val delPayload = JSONObject().apply {
                            put("user", JSONObject().put("id", oldUid))
                            put("lessonInstanceId", oldIds)
                        }
                        attendanceRequest("DELETE", "/schedule/changes/leader", c, delPayload.toString())
                    }

                    val anchors = mutableListOf<String>()
                    var cur = startDate
                    while (!cur.isAfter(endDate)) {
                        anchors.add(cur.toString())
                        cur = cur.plusDays(7)
                    }
                    if (!anchors.contains(endDate.toString())) {
                        anchors.add(endDate.toString())
                    }

                    val collected = JSONArray()
                    val seen = HashSet<String>()
                    for (anchor in anchors) {
                        val items = JSONArray(attendanceRequest("GET", "/schedule/check-in?date=$anchor", c))
                        for (i in 0 until items.length()) {
                            val item = items.getJSONObject(i)
                            val lid = item.get("id").toString()
                            if (seen.contains(lid)) continue
                            val stRaw = item.optString("start", "").take(10)
                            val stDate = runCatching { LocalDate.parse(stRaw) }.getOrNull() ?: continue
                            if (!stDate.isBefore(startDate) && !stDate.isAfter(endDate)) {
                                seen.add(lid)
                                collected.put(lid)
                            }
                        }
                    }
                    if (collected.length() == 0) {
                        throw BadRequestException("В выбранные даты занятий не найдено.")
                    }
                    val grantPayload = JSONObject().apply {
                        put("user", JSONObject().put("id", userId))
                        put("lessonInstanceId", collected)
                    }
                    attendanceRequest("POST", "/schedule/changes/leader", c, grantPayload.toString())
                    return 200 to attendanceRequest("GET", "/schedule/changes/leader", c)
                }
            }
        }

        if (path == "/api/attendance/stats/student" && method == "GET") {
            return 200 to attendanceRequest("GET", "/schedule/stats/student", c)
        }

        if (path.startsWith("/api/attendance/stats/group/") && method == "GET") {
            val gid = path.removePrefix("/api/attendance/stats/group/").trim('/')
            val enc = URLEncoder.encode(gid, "UTF-8")
            return 200 to attendanceRequest("GET", "/schedule/stats/group/$enc", c)
        }

        if (path == "/api/attendance/pacs" && method == "GET") {
            val sortQ = URLEncoder.encode("""{"time":"desc"}""", "UTF-8")
            return 200 to attendanceRequest(
                "GET",
                "/integrations/user-access/me?limit=40&offset=0&sort=$sortQ",
                c
            )
        }

        return 404 to errJson("Неизвестный маршрут")
    }

    private fun handleLk(method: String, path: String, uri: Uri, bodyStr: String): Pair<Int, String> {
        val lk = lkCookie ?: return 401 to errJson("ЛК ЛЭТИ не подключён. Войдите заново через ETU ID.")

        if (method == "POST") {
            if (path == "/api/lk/notifications/read") {
                val body = JSONObject(bodyStr.ifBlank { "{}" })
                val nid = body.optString("id", "").takeIf { !body.isNull("id") }?.trim().orEmpty()
                val target = if (nid.isNotEmpty()) {
                    "/api/profile/notifications/read/${URLEncoder.encode(nid, "UTF-8")}"
                } else {
                    "/api/profile/notifications/read"
                }
                lkPatch(target, lk)
                return 200 to """{"ok":true}"""
            }

            if (path == "/api/lk/messages/send") {
                val body = JSONObject(bodyStr.ifBlank { "{}" })
                val toId = body.opt("to")?.toString()?.trim().orEmpty()
                val content = body.optString("content", "").takeIf { !body.isNull("content") }?.trim().orEmpty()
                if (toId.isEmpty() || !toId.all { it.isDigit() } || content.isEmpty()) {
                    return 400 to errJson("Укажите получателя и текст сообщения.")
                }
                return 200 to lkPostForm("/api/message/send", lk, mapOf("to" to toId, "content" to content))
            }

            if (path == "/api/lk/announcements/read") {
                val body = JSONObject(bodyStr.ifBlank { "{}" })
                val aid = body.opt("id")?.toString()?.trim().orEmpty()
                if (aid.isEmpty() || !aid.all { it.isDigit() }) {
                    return 400 to errJson("Не указано объявление")
                }
                lkPatch("/api/user-announcement/${URLEncoder.encode(aid, "UTF-8")}/read", lk)
                return 200 to """{"ok":true}"""
            }

            return 404 to errJson("Неизвестный маршрут")
        }

        if (method != "GET") return 404 to errJson("Неизвестный маршрут")

        if (path == "/api/lk/file") {
            val rawUrl = uri.getQueryParameter("url").orEmpty()
            val targetUrl = validateLkFileUrl(rawUrl)
                ?: return 400 to errJson("Недопустимая ссылка на файл ЛК")
            val dl = lkDownloadBytes(targetUrl, lk)
            val reqName = uri.getQueryParameter("name").orEmpty()
            val safeName = sanitizeFilename(reqName.ifBlank { dl.filename }, "file")
            val b64 = Base64.encodeToString(dl.bytes, Base64.NO_WRAP)
            return 200 to JSONObject().apply {
                put("name", safeName)
                put("contentType", dl.contentType)
                put("base64", b64)
            }.toString()
        }

        if (path == "/api/lk/counters") {
            val rawObj = JSONObject(lkRequest("/api/profile/menu_counters", lk))
            val msgs = rawObj.optJSONObject("messages_to")?.optInt("count", 0) ?: 0
            val anns = rawObj.optJSONObject("announcements")?.optInt("count", 0) ?: 0
            return 200 to JSONObject().apply {
                put("messages", msgs)
                put("announcements", anns)
                put("raw", rawObj)
            }.toString()
        }

        if (path == "/api/lk/messages") {
            val page = (uri.getQueryParameter("page")?.toIntOrNull() ?: 1).coerceAtLeast(1)
            val profile = JSONObject(lkRequest("/api/profile/current", lk))
            val myId = if (profile.has("id") && !profile.isNull("id")) {
                profile.opt("id")
            } else {
                profile.optJSONObject("user")?.opt("id") ?: JSONObject.NULL
            }
            val raw = lkRequest("/api/message/dialogs?current_page=$page&page_size=25", lk).trim()
            val (pag, dialogs) = parsePaginatedPair(raw, "dialogs")
            return 200 to JSONObject().apply {
                put("myUserId", myId)
                put("pagination", pag)
                put("dialogs", dialogs)
            }.toString()
        }

        if (path.startsWith("/api/lk/messages/dialog/")) {
            val uid = path.removePrefix("/api/lk/messages/dialog/").trim('/')
            if (uid.isEmpty() || !uid.all { it.isDigit() }) {
                return 400 to errJson("Не указан собеседник")
            }
            val page = (uri.getQueryParameter("page")?.toIntOrNull() ?: 1).coerceAtLeast(1)
            val contact = runCatching {
                JSONObject(lkRequest("/api/contact-list/contact-info/$uid", lk))
            }.getOrElse { JSONObject() }
            val raw = lkRequest("/api/message/with-user/$uid?id=$uid&current_page=$page&page_size=20", lk).trim()
            val (pag, msgs) = parsePaginatedPair(raw, "messages")
            return 200 to JSONObject().apply {
                put("contact", contact)
                put("pagination", pag)
                put("messages", msgs)
            }.toString()
        }

        if (path == "/api/lk/announcements") {
            val page = (uri.getQueryParameter("page")?.toIntOrNull() ?: 1).coerceAtLeast(1)
            val raw = lkRequest("/api/user-announcement?current_page=$page&page_size=30", lk).trim()
            val (pag, items) = parsePaginatedPair(raw, "announcements")
            var unread = 0
            for (i in 0 until items.length()) {
                val item = items.optJSONObject(i) ?: continue
                if (item.optInt("is_read", 1) == 0) unread++
            }
            return 200 to JSONObject().apply {
                put("pagination", pag)
                put("announcements", items)
                put("unreadCount", unread)
            }.toString()
        }

        if (path == "/api/lk/notifications") {
            val raw = lkRequest("/api/profile/notifications", lk).trim()
            val arr = when {
                raw.startsWith("[") -> JSONArray(raw)
                raw.startsWith("{") -> {
                    val obj = JSONObject(raw)
                    obj.optJSONArray("notifications") ?: obj.optJSONArray("data") ?: JSONArray()
                }
                else -> JSONArray()
            }
            var unread = 0
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                if (item.isNull("read_at") || item.optString("read_at", "").isBlank()) {
                    unread++
                }
            }
            return 200 to JSONObject().apply {
                put("notifications", arr)
                put("unreadCount", unread)
            }.toString()
        }

        if (path == "/api/lk/profile") {
            return 200 to lkRequest("/api/profile/current", lk)
        }

        if (path == "/api/lk/max-link") {
            val raw = lkRequest("/api/profile/messenger-max-edu-group-link", lk)
            val url = extractFirstUrl(raw)
            val groupName = runCatching { JSONObject(raw.trim()).optString("edu_group_name", "") }.getOrNull()
            return 200 to JSONObject().apply {
                put("url", url ?: JSONObject.NULL)
                if (!groupName.isNullOrBlank()) put("groupName", groupName)
            }.toString()
        }

        if (path == "/api/lk/medical") {
            val profile = parseJsonObjectSafe(lkRequest("/api/profile/current", lk))
            val uid = if (profile.has("id") && !profile.isNull("id")) {
                profile.opt("id")?.toString()
            } else {
                profile.optJSONObject("user")?.opt("id")?.toString()
            }
            if (uid.isNullOrBlank()) {
                return 200 to JSONObject().apply {
                    put("active", JSONArray())
                    put("entries", JSONArray())
                    put("exemption", JSONObject.NULL)
                }.toString()
            }
            val encUid = URLEncoder.encode(uid, "UTF-8")
            val activeRaw = try {
                lkRequest("/api/medical-document/active/user/$encUid?page=1", lk)
            } catch (e: UnauthorizedException) {
                throw e
            } catch (_: Exception) {
                ""
            }
            val entriesRaw = try {
                lkRequest("/api/medical-document/user/$encUid?page=1", lk)
            } catch (e: UnauthorizedException) {
                throw e
            } catch (_: Exception) {
                ""
            }

            fun extractItems(arr: JSONArray): JSONArray {
                val out = JSONArray()
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    if (obj.optInt("id", 0) != -1) out.put(obj)
                }
                return out
            }

            val rawActiveArr = parseJsonArrayFlexible(activeRaw, "data")
            val active = extractItems(rawActiveArr)
            val entries = extractItems(parseJsonArrayFlexible(entriesRaw, "data"))
            var exemption: Any = JSONObject.NULL
            for (i in 0 until rawActiveArr.length()) {
                val first = rawActiveArr.optJSONObject(i) ?: continue
                val stEx = first.optJSONObject("student")?.opt("fluorography_medical_exemption")
                val wkEx = first.optJSONObject("worker")?.opt("fluorography_medical_exemption")
                if (stEx != null && stEx !== JSONObject.NULL) {
                    exemption = stEx
                    break
                }
                if (wkEx != null && wkEx !== JSONObject.NULL) {
                    exemption = wkEx
                    break
                }
            }
            return 200 to JSONObject().apply {
                put("active", active)
                put("entries", entries)
                put("exemption", exemption)
            }.toString()
        }

        if (path == "/api/lk/gradebook") {
            val profile = parseJsonObjectSafe(lkRequest("/api/profile/current", lk))
            val educations = profile.optJSONArray("educations") ?: JSONArray()
            val reqEdu = uri.getQueryParameter("educationId")?.toIntOrNull()
            var eduId: Int? = reqEdu
            if (eduId == null && educations.length() > 0) {
                for (i in 0 until educations.length()) {
                    val ed = educations.optJSONObject(i) ?: continue
                    val stId = ed.optJSONObject("dict_education_statuses")?.optInt("id", -1) ?: -1
                    if ((stId == 1 || stId == 2) && ed.has("id") && !ed.isNull("id")) {
                        eduId = ed.optInt("id")
                        break
                    }
                }
                if (eduId == null) {
                    val firstEd = educations.optJSONObject(0)
                    if (firstEd != null && firstEd.has("id") && !firstEd.isNull("id")) {
                        eduId = firstEd.optInt("id")
                    }
                }
            }
            val gradesJson = if (eduId != null) {
                try {
                    parseJsonObjectSafe(lkRequest("/api/education/$eduId/grades", lk))
                } catch (e: UnauthorizedException) {
                    throw e
                } catch (_: Exception) {
                    JSONObject()
                }
            } else {
                JSONObject()
            }
            val out = JSONObject().apply {
                put("educations", educations)
                put("educationId", eduId ?: JSONObject.NULL)
                put("grades", gradesJson.optJSONArray("grades") ?: JSONArray())
                put("regradeTickets", gradesJson.optJSONArray("regrade_tickets") ?: JSONArray())
            }
            return 200 to out.toString()
        }

        if (path == "/api/lk/hostel") {
            var contracts = try {
                parseJsonArrayFlexible(lkRequest("/api/hostel-accommodation-contracts", lk), "data", "contracts")
            } catch (e: UnauthorizedException) {
                throw e
            } catch (_: Exception) {
                JSONArray()
            }
            if (contracts.length() == 0) {
                contracts = try {
                    parseJsonArrayFlexible(lkRequest("/api/hostel-contracts", lk), "data", "contracts")
                } catch (e: UnauthorizedException) {
                    throw e
                } catch (_: Exception) {
                    JSONArray()
                }
            }
            val enriched = JSONArray()
            for (i in 0 until contracts.length()) {
                val rawObj = contracts.optJSONObject(i) ?: continue
                val cObj = JSONObject(rawObj.toString())
                val cid = if (cObj.has("id") && !cObj.isNull("id")) {
                    cObj.opt("id")?.toString()?.trim().orEmpty()
                } else {
                    ""
                }
                val ops = if (cid.isNotEmpty()) {
                    try {
                        parseJsonObjectSafe(lkRequest("/api/hostel-accommodation-contracts/$cid/operations", lk))
                    } catch (e: UnauthorizedException) {
                        throw e
                    } catch (_: Exception) {
                        JSONObject()
                    }
                } else {
                    JSONObject()
                }
                cObj.put("operations", ops)
                enriched.put(cObj)
            }
            return 200 to JSONObject().put("contracts", enriched).toString()
        }

        if (path == "/api/lk/scholarships") {
            val paygrounds = try {
                parseJsonArrayFlexible(lkRequest("/api/scholarships", lk), "data", "scholarships")
            } catch (e: UnauthorizedException) {
                throw e
            } catch (_: Exception) {
                JSONArray()
            }
            val items = JSONArray()
            val limit = minOf(paygrounds.length(), 5)
            for (i in 0 until limit) {
                val rawPg = paygrounds.optJSONObject(i) ?: continue
                val pg = JSONObject(rawPg.toString())
                val pid = if (pg.has("id") && !pg.isNull("id")) {
                    pg.opt("id")?.toString()?.trim().orEmpty()
                } else {
                    ""
                }
                val pays = if (pid.isNotEmpty()) {
                    try {
                        parseJsonArrayFlexible(lkRequest("/api/scholarships/$pid/pays", lk), "data", "pays")
                    } catch (e: UnauthorizedException) {
                        throw e
                    } catch (_: Exception) {
                        JSONArray()
                    }
                } else {
                    JSONArray()
                }
                pg.put("pays", pays)
                items.put(pg)
            }
            return 200 to JSONObject().put("scholarships", items).toString()
        }

        return 404 to errJson("Неизвестный маршрут LK")
    }

    private fun enrichLeaderStudents(cookie: String, lessonId: String, groupId: String?): String {
        val encId = URLEncoder.encode(lessonId, "UTF-8")
        val baseObj = JSONObject(attendanceRequest("GET", "/schedule/check-in/leader/$encId", cookie))
        val users = baseObj.optJSONArray("users") ?: JSONArray()
        val hints = HashMap<Int, Pair<Boolean, Boolean?>>()

        if (!groupId.isNullOrEmpty()) {
            runCatching {
                val cacheKey = "${sha256Hex(cookie)}:$groupId"
                val now = System.currentTimeMillis()
                val cached = groupStatsCache[cacheKey]
                val rawStats = if (cached != null && now - cached.first < GROUP_STATS_TTL_MS) {
                    cached.second
                } else {
                    val fresh = attendanceRequest(
                        "GET",
                        "/schedule/stats/group/${URLEncoder.encode(groupId, "UTF-8")}",
                        cookie
                    )
                    groupStatsCache[cacheKey] = now to fresh
                    fresh
                }
                val statsObj = JSONObject(rawStats)
                val lessons = statsObj.optJSONArray("lessons") ?: JSONArray()
                outer@ for (i in 0 until lessons.length()) {
                    val insts = lessons.getJSONObject(i).optJSONArray("lessonInstances") ?: continue
                    for (j in 0 until insts.length()) {
                        val inst = insts.getJSONObject(j)
                        if (inst.opt("id")?.toString() == lessonId) {
                            val reps = inst.optJSONArray("userLessonInstanceReports") ?: JSONArray()
                            for (k in 0 until reps.length()) {
                                val rep = reps.getJSONObject(k)
                                val uid = if (rep.has("userId") && !rep.isNull("userId")) {
                                    rep.getInt("userId")
                                } else {
                                    rep.optJSONObject("user")?.optInt("id", -1) ?: -1
                                }
                                if (uid >= 0) {
                                    val tr = rep.optBoolean("teacherReported", false)
                                    val ar = if (rep.has("accessReported") && !rep.isNull("accessReported")) {
                                        rep.getBoolean("accessReported")
                                    } else {
                                        null
                                    }
                                    hints[uid] = tr to ar
                                }
                            }
                            break@outer
                        }
                    }
                }
            }
        }

        if (hints.isNotEmpty()) {
            for (i in 0 until users.length()) {
                val item = users.getJSONObject(i)
                val uid = item.optJSONObject("user")?.optInt("id", -1) ?: -1
                val h = hints[uid] ?: continue
                item.put("teacherReported", h.first)
                if (h.second != null) item.put("accessReported", h.second)
            }
        }

        baseObj.put("hasHints", hints.isNotEmpty())
        return baseObj.toString()
    }

    private fun etuIdLogin(email: String, password: String): Triple<String, String?, JSONObject> {
        // 1. Start OAuth on digital.etu.ru
        val startResp = httpCall(
            method = "GET",
            url = "$ATTENDANCE_BASE/auth/etuid",
            followRedirects = false
        )
        val authorizeLocation = startResp.location
            ?: throw RuntimeException("Не удалось начать авторизацию через ETU ID.")
        val initCookie = extractCookie(startResp.setCookies, "connect.digital-attendance")
            ?: throw RuntimeException("Не получен cookie сессии ЛЭТИ.")
        var attSessionCookie = initCookie
        val oauthQuery = URI(authorizeLocation).rawQuery.orEmpty()

        // 2. Initialize CSRF + session on api.id.etu.ru
        val idCookies = CookieManager(null, CookiePolicy.ACCEPT_ALL)
        val idHeaders = mapOf(
            "Accept" to "application/json",
            "Origin" to "https://id.etu.ru",
            "Referer" to "https://id.etu.ru/",
            "X-App-Locale" to "ru"
        )
        val initRes = httpCall("GET", "$ID_BASE/initialize", headers = idHeaders, cookieManager = idCookies)
        var csrfToken = JSONObject(initRes.body).optString("token", "")
        if (csrfToken.isEmpty()) throw RuntimeException("Не удалось получить CSRF-токен ETU ID.")

        // 3. Submit login credentials
        val loginPayload = JSONObject().apply {
            put("email", email)
            put("password", password)
            put("remember", true)
            put("_token", csrfToken)
        }.toString()
        val loginRes = httpCall(
            method = "POST",
            url = "$ID_BASE/auth/login",
            headers = idHeaders + ("Content-Type" to "application/json"),
            body = loginPayload,
            cookieManager = idCookies
        )
        if (loginRes.code !in 200..299) {
            throw UnauthorizedException(parseLaravelError(loginRes.body))
        }

        // Refresh CSRF token
        runCatching {
            val refRes = httpCall("GET", "$ID_BASE/initialize", headers = idHeaders, cookieManager = idCookies)
            val tok = JSONObject(refRes.body).optString("token", "")
            if (tok.isNotEmpty()) csrfToken = tok
        }

        // 4. OAuth authorize on api.id.etu.ru/portal
        val cbUrl = resolveOAuthCallback(oauthQuery, idCookies, idHeaders, csrfToken)
            ?: throw RuntimeException("ETU ID не вернул ссылку перенаправления.")

        // 5. Deliver authorization code to digital.etu.ru
        if (!isAllowedHttpsUrl(cbUrl, "digital.etu.ru")) {
            throw RuntimeException("ETU ID вернул недопустимый адрес перенаправления.")
        }
        var curUrl = cbUrl
        for (hop in 0 until 5) {
            if (!isAllowedHttpsUrl(curUrl, "digital.etu.ru")) break
            val cbRes = httpCall(
                method = "GET",
                url = curUrl,
                headers = mapOf(
                    "Cookie" to "connect.digital-attendance=$attSessionCookie",
                    "Accept" to "text/html,application/json"
                ),
                followRedirects = false
            )
            extractCookie(cbRes.setCookies, "connect.digital-attendance")?.let { attSessionCookie = it }
            if (cbRes.code in listOf(301, 302, 303, 307, 308) && cbRes.location != null) {
                val next = URI(curUrl).resolve(cbRes.location).toString()
                if (isAllowedHttpsUrl(next, "digital.etu.ru")) {
                    curUrl = next
                    continue
                }
            }
            break
        }

        // 6. Verify user session
        val userEnv = JSONObject(attendanceRequest("GET", "/auth/current-user", attSessionCookie))
        val userObj = userEnv.optJSONObject("user")
            ?: throw RuntimeException("Сессия не подтверждена сервером ЛЭТИ.")

        // 7. Non-fatal LK SSO
        val lkSess = runCatching { lkEtuIdSso(idCookies, idHeaders, csrfToken) }.getOrNull()
        return Triple(attSessionCookie, lkSess, userObj)
    }

    private fun resolveOAuthCallback(
        oauthQuery: String,
        idCookies: CookieManager,
        idHeaders: Map<String, String>,
        csrfToken: String
    ): String? {
        val getRes = httpCall(
            method = "GET",
            url = "$ID_PORTAL_BASE/oauth/authorize?$oauthQuery",
            headers = idHeaders,
            cookieManager = idCookies
        )
        if (getRes.code !in 200..299) {
            throw RuntimeException("Ошибка OAuth ETU ID (${getRes.code})")
        }
        val oauthData = JSONObject(getRes.body)
        if (oauthData.optString("status") == "redirect") {
            return oauthData.optString("redirect", "").takeIf { it.isNotEmpty() }
        }
        val inner = oauthData.optJSONObject("data") ?: return null
        val st = inner.optString("state", "")
        val cid = inner.optJSONObject("client")?.opt("id")
        val atok = inner.optString("auth_token", "")
        if (st.isEmpty() || cid == null || atok.isEmpty()) {
            throw RuntimeException("ETU ID запросил дополнительное подтверждение.")
        }
        val approvePayload = JSONObject().apply {
            put("state", st)
            put("client_id", cid)
            put("auth_token", atok)
            put("_token", csrfToken)
        }.toString()
        val postRes = httpCall(
            method = "POST",
            url = "$ID_PORTAL_BASE/oauth/authorize",
            headers = idHeaders + ("Content-Type" to "application/json"),
            body = approvePayload,
            cookieManager = idCookies
        )
        return JSONObject(postRes.body).optString("redirect", "").takeIf { it.isNotEmpty() }
    }

    private fun lkEtuIdSso(
        idCookies: CookieManager,
        idHeaders: Map<String, String>,
        csrfToken: String
    ): String? {
        val lkCookies = CookieManager(null, CookiePolicy.ACCEPT_ALL)
        val initRes = httpCall(
            method = "GET",
            url = "$LK_BASE/etuid/auth/initialize?force=1",
            cookieManager = lkCookies,
            followRedirects = false
        )
        val authLoc = initRes.location ?: return null
        val lkQuery = URI(authLoc).rawQuery.orEmpty()
        val cbUrl = resolveOAuthCallback(lkQuery, idCookies, idHeaders, csrfToken) ?: return null
        if (!isAllowedHttpsUrl(cbUrl, "lk.etu.ru")) return null

        var cur = cbUrl
        for (hop in 0 until 6) {
            if (!isAllowedHttpsUrl(cur, "lk.etu.ru")) break
            val res = httpCall(
                method = "GET",
                url = cur,
                headers = mapOf("Accept" to "text/html,application/json"),
                cookieManager = lkCookies,
                followRedirects = false
            )
            if (res.code in listOf(301, 302, 303, 307, 308) && res.location != null) {
                val next = URI(cur).resolve(res.location).toString()
                if (isAllowedHttpsUrl(next, "lk.etu.ru")) {
                    cur = next
                    continue
                }
            }
            break
        }

        val lkSess = lkCookies.cookieStore.cookies
            .lastOrNull { it.name == "lk_etu_ru_session" && it.value.isNotBlank() }
            ?.value ?: return null
        lkRequest("/api/profile/current", lkSess)
        return lkSess
    }

    private fun cachedPublicGet(key: String, url: String): String {
        val now = System.currentTimeMillis()
        val cached = publicCache[key]
        if (cached != null && now - cached.first < CACHE_TTL_MS) {
            return cached.second
        }
        val res = httpCall("GET", url, headers = mapOf("Accept" to "application/json"))
        if (res.code !in 200..299) {
            throw RuntimeException("HTTP ${res.code} при загрузке расписания")
        }
        publicCache[key] = now to res.body
        return res.body
    }

    private fun attendanceRequest(method: String, path: String, cookie: String, body: String? = null): String {
        val headers = mutableMapOf(
            "Accept" to "application/json",
            "Cookie" to "connect.digital-attendance=$cookie"
        )
        if (body != null) headers["Content-Type"] = "application/json"
        val res = httpCall(method, "$ATTENDANCE_BASE$path", headers = headers, body = body)
        if (res.code == 401 || res.code == 403) {
            throw UnauthorizedException("Сессия истекла или требуется авторизация.")
        }
        if (res.code !in 200..299) {
            throw RuntimeException("HTTP ${res.code}: ${res.body.take(200)}")
        }
        return res.body.ifBlank { "{}" }
    }

    private fun lkRequest(path: String, lkSess: String): String {
        val headers = mapOf(
            "Accept" to "application/json",
            "X-Requested-With" to "XMLHttpRequest",
            "Cookie" to "lk_etu_ru_session=$lkSess"
        )
        val res = httpCall("GET", "$LK_BASE$path", headers = headers)
        if (res.code == 401 || res.code == 403) {
            throw UnauthorizedException("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        }
        if (res.code !in 200..299) {
            throw RuntimeException("LK HTTP ${res.code}: ${res.body.take(200)}")
        }
        return res.body.ifBlank { "{}" }
    }

    private fun buildFreeRooms(dayIdx: Int, weekStr: String): String {
        val cacheKey = "freerooms:$dayIdx:$weekStr"
        val now = System.currentTimeMillis()
        val cached = publicCache[cacheKey]
        if (cached != null && now - cached.first < CACHE_TTL_MS) {
            return cached.second
        }

        val dayCodes = arrayOf("MON", "TUE", "WED", "THU", "FRI", "SAT")
        val dayCode = dayCodes[dayIdx]
        val auds = JSONArray(cachedPublicGet("auditoriums", "$DIGITAL_GENERAL_BASE/dicts/auditoriums"))
        val daySched = JSONObject(cachedPublicGet("daysched:$dayCode", "$MOBILE_BASE/schedule?weekDay=$dayCode"))

        val busyMap = HashMap<String, MutableList<JSONObject>>()
        val seenSlots = HashMap<String, HashSet<String>>()
        val dayKey = dayIdx.toString()

        val gKeys = daySched.keys()
        while (gKeys.hasNext()) {
            val gk = gKeys.next()
            val lessons = daySched.optJSONObject(gk)
                ?.optJSONObject("days")
                ?.optJSONObject(dayKey)
                ?.optJSONArray("lessons") ?: continue
            for (i in 0 until lessons.length()) {
                val l = lessons.optJSONObject(i) ?: continue
                val lw = l.optString("week", "").takeIf { !l.isNull("week") }?.trim().orEmpty()
                if (lw.isNotEmpty() && lw != "0" && lw != weekStr) continue
                val rm = l.optString("room", "").takeIf { !l.isNull("room") }?.trim().orEmpty()
                if (rm.isEmpty()) continue
                val s = l.optString("start_time", "").trim()
                val e = l.optString("end_time", "").trim()
                val ss = if (l.has("start_time_seconds") && !l.isNull("start_time_seconds")) {
                    l.optInt("start_time_seconds", -1).takeIf { it >= 0 }
                } else parseHhmmSec(s)
                val es = if (l.has("end_time_seconds") && !l.isNull("end_time_seconds")) {
                    l.optInt("end_time_seconds", -1).takeIf { it >= 0 }
                } else parseHhmmSec(e)
                if (ss == null || es == null) continue

                val slotKey = "$s|$e"
                val set = seenSlots.getOrPut(rm) { HashSet() }
                if (!set.add(slotKey)) continue
                val list = busyMap.getOrPut(rm) { mutableListOf() }
                list.add(JSONObject().apply {
                    put("s", s)
                    put("e", e)
                    put("ss", ss)
                    put("es", es)
                    put("n", l.optString("name", ""))
                    put("t", l.optString("subjectType", ""))
                })
            }
        }

        val roomList = mutableListOf<Pair<Pair<Int, String>, JSONObject>>()
        for (i in 0 until auds.length()) {
            val a = auds.optJSONObject(i) ?: continue
            val rawTypes = a.optJSONArray("auditoriumTypes") ?: JSONArray()
            val types = JSONArray()
            var isFake = false
            for (j in 0 until rawTypes.length()) {
                val t = rawTypes.optString(j, "")
                if (t == "Fake") isFake = true
                if (t.isNotEmpty()) types.put(t)
            }
            if (isFake) continue

            val disp = a.optString("displayName", "").takeIf { !a.isNull("displayName") && it.isNotBlank() }
                ?: a.optString("number", "").takeIf { !a.isNull("number") && it.isNotBlank() }
                ?: continue
            val rmDisp = disp.trim()
            val rmNum = a.optString("number", "").takeIf { !a.isNull("number") }?.trim().orEmpty()
            val busyList = (busyMap[rmDisp] ?: busyMap[rmNum])?.sortedBy { it.optInt("ss") } ?: emptyList()
            val busyArr = JSONArray()
            busyList.forEach { busyArr.put(it) }

            val bld = a.optInt("buildingId", 0)
            val item = JSONObject().apply {
                put("name", rmDisp)
                put("building", bld)
                put("capacity", if (a.isNull("capacity")) JSONObject.NULL else a.opt("capacity"))
                put("types", types)
                put("comment", a.optString("comment", "").takeIf { !a.isNull("comment") } ?: "")
                put("dept", a.optBoolean("departmentOwner", false))
                put("repair", a.optBoolean("repair", false))
                put("reserve", a.optBoolean("reserve", false))
                put("busy", busyArr)
            }
            roomList.add((bld to rmDisp) to item)
        }

        roomList.sortWith(compareBy({ it.first.first }, { it.first.second }))
        val roomsArr = JSONArray()
        roomList.forEach { roomsArr.put(it.second) }
        val resStr = JSONObject().apply {
            put("day", dayIdx)
            put("week", weekStr)
            put("rooms", roomsArr)
        }.toString()
        publicCache[cacheKey] = now to resStr
        return resStr
    }

    private fun cleanHtmlText(fragment: String?): String {
        if (fragment.isNullOrBlank()) return ""
        val noTags = fragment.replace(Regex("""<[^>]+>"""), " ")
        val decoded = Html.fromHtml(noTags, Html.FROM_HTML_MODE_LEGACY).toString()
        return decoded.replace(Regex("""\s+"""), " ").trim()
    }

    private fun extractDivBlocks(src: String, markerRe: Regex): List<Pair<Int, String>> {
        val blocks = mutableListOf<Pair<Int, String>>()
        val divTagRe = Regex("""<(/?)div\b[^>]*>""", RegexOption.IGNORE_CASE)
        for (m in markerRe.findAll(src)) {
            val pos = m.range.first
            var depth = 0
            var cursor = pos
            var endPos = src.length
            while (cursor < src.length) {
                val nxt = divTagRe.find(src, cursor) ?: break
                if (nxt.groupValues[1] == "/") {
                    depth--
                    if (depth <= 0) {
                        endPos = nxt.range.last + 1
                        break
                    }
                } else {
                    depth++
                }
                cursor = nxt.range.last + 1
            }
            blocks.add(pos to src.substring(pos, endPos))
        }
        return blocks
    }

    private fun parseTvstendHtml(htmlText: String, screenKey: String, defaultCat: String): List<JSONObject> {
        var src = htmlText.replace(Regex("""<!--.*?-->""", setOf(RegexOption.DOT_MATCHES_ALL)), " ")
        src = src.replace(Regex("""<(script|style)\b[^>]*>.*?</\1>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE)), " ")

        val tokens = mutableListOf<Triple<Int, String, String>>()
        val h4Re = Regex("""<h4([^>]*)>(.*?)</h4>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        for (hm in h4Re.findAll(src)) {
            val attrs = hm.groupValues[1]
            if (Regex("""\beng\b""", RegexOption.IGNORE_CASE).containsMatchIn(attrs)) continue
            val title = cleanHtmlText(hm.groupValues[2])
            if (title.isNotEmpty()) tokens.add(Triple(hm.range.first, "cat", title))
        }

        val bludoRe = Regex("""<div\b[^>]*class=["'][^"']*\bbludo\b[^"']*["'][^>]*>""", RegexOption.IGNORE_CASE)
        for ((pos, block) in extractDivBlocks(src, bludoRe)) {
            tokens.add(Triple(pos, "item", block))
        }
        tokens.sortBy { it.first }

        val catOrder = mutableListOf<String>()
        val catItems = LinkedHashMap<String, JSONArray>()
        val catSeen = HashMap<String, HashSet<String>>()
        var currentCat = defaultCat

        val h2Re = Regex("""<h2[^>]*>(.*?)</h2>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val nameDivRe = Regex("""<div\b[^>]*class=["'][^"']*\bname\b[^"']*["'][^>]*>(.*?)</div>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val pRe = Regex("""<p\b[^>]*>(.*?)</p>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val wRe = Regex("""class=["'][^"']*\b(?:massa|gr)\b[^"']*["'][^>]*>(.*?)</div>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val kRe = Regex("""class=["'][^"']*\bkalor\b[^"']*["'][^>]*>(.*?)</div>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val h3Re = Regex("""<h3[^>]*>(.*?)</h3>""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))
        val cenRe = Regex("""class=["'][^"']*\b(?:price|price-qr|cen)\b[^"']*["'][^>]*>(.*?)</""", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE))

        for ((_, kind, value) in tokens) {
            if (kind == "cat") {
                currentCat = value
                continue
            }
            val block = value
            var name = h2Re.find(block)?.let { cleanHtmlText(it.groupValues[1]) }.orEmpty()
            if (name.isEmpty()) {
                nameDivRe.find(block)?.let { m ->
                    name = cleanHtmlText(pRe.replace(m.groupValues[1], " "))
                }
            }
            if (name.isEmpty() || name.equals("нет данных", ignoreCase = true)) continue

            var desc = pRe.find(block)?.let { cleanHtmlText(it.groupValues[1]) }.orEmpty()
            if (desc.equals(name, ignoreCase = true)) desc = ""
            val weight = wRe.find(block)?.let { cleanHtmlText(it.groupValues[1]) }.orEmpty()
            val kcal = kRe.find(block)?.let { cleanHtmlText(it.groupValues[1]) }.orEmpty()
            var price = h3Re.find(block)?.let { cleanHtmlText(it.groupValues[1]) }.orEmpty()
            if (price.isEmpty()) {
                price = cenRe.find(block)?.let { cleanHtmlText(it.groupValues[1]) }.orEmpty()
            }

            if (!catItems.containsKey(currentCat)) {
                catOrder.add(currentCat)
                catItems[currentCat] = JSONArray()
                catSeen[currentCat] = HashSet()
            }
            val dedupKey = "${name.lowercase()}|$price"
            val seen = catSeen[currentCat]!!
            if (!seen.add(dedupKey)) continue

            catItems[currentCat]!!.put(JSONObject().apply {
                put("name", name)
                put("desc", desc)
                put("weight", weight)
                put("kcal", kcal)
                put("price", price)
            })
        }

        val result = mutableListOf<JSONObject>()
        catOrder.forEachIndexed { idx, title ->
            val items = catItems[title] ?: return@forEachIndexed
            if (items.length() > 0) {
                result.add(JSONObject().apply {
                    put("id", "${screenKey}_$idx")
                    put("screen", screenKey)
                    put("title", title)
                    put("items", items)
                })
            }
        }
        return result
    }

    private fun fetchCanteenMenu(force: Boolean): String {
        val now = System.currentTimeMillis()
        val cached = canteenCache
        if (!force && cached != null && (now - cached.first) < CANTEEN_TTL_MS) {
            return JSONObject(cached.second).apply {
                put("cached", true)
                put("stale", false)
            }.toString()
        }

        val screens = listOf(
            Triple("main", CANTEEN_MAIN_URL, "Основное меню"),
            Triple("drinks", CANTEEN_DRINKS_URL, "Напитки")
        )
        val categoriesArr = JSONArray()
        var successCount = 0
        for ((skey, url, defaultCat) in screens) {
            runCatching {
                val res = httpCall(
                    method = "GET",
                    url = url,
                    headers = mapOf("User-Agent" to "EtuPulse/1.0", "Accept" to "text/html")
                )
                if (res.code in 200..299) {
                    successCount++
                    parseTvstendHtml(res.body, skey, defaultCat).forEach { categoriesArr.put(it) }
                }
            }
        }

        if (successCount == 0 && cached != null) {
            return JSONObject(cached.second).apply {
                put("cached", true)
                put("stale", true)
                put("note", "Табло временно недоступно — показано меню из последнего кэша.")
            }.toString()
        }

        val offline = successCount == 0
        val empty = categoriesArr.length() == 0
        val note = when {
            offline -> "Табло буфета временно недоступно."
            empty -> "На онлайн-табло буфета сейчас нет активного меню — обычно оно отображается в рабочие часы."
            else -> ""
        }
        val payloadStr = JSONObject().apply {
            put("updatedAt", Instant.now().toString())
            put("cached", false)
            put("stale", false)
            put("empty", empty)
            put("offline", offline)
            put("note", note)
            put("sourceUrl", "http://latte.tvstend.ru/")
            put("fallbackUrls", JSONObject().apply {
                put("main", CANTEEN_MAIN_URL)
                put("drinks", CANTEEN_DRINKS_URL)
            })
            put("categories", categoriesArr)
        }.toString()
        if (!offline) {
            canteenCache = now to payloadStr
        }
        return payloadStr
    }

    private fun parseHhmmSec(raw: String): Int? {
        val m = Regex("""^(\d{1,2}):(\d{2})$""").matchEntire(raw.trim()) ?: return null
        return m.groupValues[1].toInt() * 3600 + m.groupValues[2].toInt() * 60
    }

    private fun parsePaginatedPair(raw: String, fallbackKey: String): Pair<JSONObject, JSONArray> {
        if (raw.startsWith("[")) {
            val arr = JSONArray(raw)
            val pag = if (arr.length() >= 1) arr.optJSONObject(0) ?: JSONObject() else JSONObject()
            val items = if (arr.length() >= 2) arr.optJSONArray(1) ?: JSONArray() else JSONArray()
            return pag to items
        }
        if (raw.startsWith("{")) {
            val obj = JSONObject(raw)
            val pag = obj.optJSONObject("pagination") ?: JSONObject()
            val items = obj.optJSONArray(fallbackKey) ?: obj.optJSONArray("data") ?: JSONArray()
            return pag to items
        }
        return JSONObject() to JSONArray()
    }

    private fun parseJsonObjectSafe(raw: String?): JSONObject {
        val t = raw?.trim().orEmpty()
        if (!t.startsWith("{")) return JSONObject()
        return runCatching { JSONObject(t) }.getOrElse { JSONObject() }
    }

    private fun parseJsonArrayFlexible(raw: String?, vararg keys: String): JSONArray {
        val t = raw?.trim().orEmpty()
        if (t.isEmpty()) return JSONArray()
        if (t.startsWith("[")) {
            return runCatching { JSONArray(t) }.getOrElse { JSONArray() }
        }
        if (t.startsWith("{")) {
            val obj = parseJsonObjectSafe(t)
            for (k in keys) {
                val arr = obj.optJSONArray(k)
                if (arr != null) return arr
            }
        }
        return JSONArray()
    }

    private fun lkCsrfHeaders(lkSess: String): MutableMap<String, String> {
        val preRes = httpCall(
            method = "GET",
            url = "$LK_BASE/api/profile/menu_counters",
            headers = mapOf(
                "Accept" to "application/json",
                "X-Requested-With" to "XMLHttpRequest",
                "Cookie" to "lk_etu_ru_session=$lkSess"
            )
        )
        if (preRes.code == 401 || preRes.code == 403) {
            throw UnauthorizedException("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        }
        val xsrfRaw = extractCookie(preRes.setCookies, "XSRF-TOKEN")
        val headers = mutableMapOf(
            "Accept" to "application/json",
            "X-Requested-With" to "XMLHttpRequest",
            "Origin" to LK_BASE,
            "Referer" to "$LK_BASE/student"
        )
        var cookieStr = "lk_etu_ru_session=$lkSess"
        if (!xsrfRaw.isNullOrEmpty()) {
            cookieStr += "; XSRF-TOKEN=$xsrfRaw"
            val decoded = runCatching { URLDecoder.decode(xsrfRaw, "UTF-8") }.getOrDefault(xsrfRaw)
            headers["X-XSRF-TOKEN"] = decoded
        }
        headers["Cookie"] = cookieStr
        return headers
    }

    private fun lkPatch(path: String, lkSess: String): String {
        val headers = lkCsrfHeaders(lkSess)
        val res = try {
            httpCall("PATCH", "$LK_BASE$path", headers = headers)
        } catch (_: ProtocolException) {
            httpCall(
                "POST",
                "$LK_BASE$path",
                headers = headers + ("X-HTTP-Method-Override" to "PATCH") + ("Content-Type" to "application/json"),
                body = """{"_method":"PATCH"}"""
            )
        }
        if (res.code == 401 || res.code == 403) {
            throw UnauthorizedException("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        }
        if (res.code !in 200..299) {
            throw RuntimeException("LK HTTP ${res.code}: ${res.body.take(200)}")
        }
        return res.body.ifBlank { "{}" }
    }

    private fun lkPostForm(path: String, lkSess: String, form: Map<String, String>): String {
        val headers = lkCsrfHeaders(lkSess)
        headers["Content-Type"] = "application/x-www-form-urlencoded; charset=utf-8"
        val body = form.entries.joinToString("&") { (k, v) ->
            "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}"
        }
        val res = httpCall("POST", "$LK_BASE$path", headers = headers, body = body)
        if (res.code == 401 || res.code == 403) {
            throw UnauthorizedException("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        }
        if (res.code !in 200..299) {
            throw RuntimeException("LK HTTP ${res.code}: ${res.body.take(200)}")
        }
        return res.body.ifBlank { "{}" }
    }

    private data class HttpRes(
        val code: Int,
        val body: String,
        val location: String?,
        val setCookies: List<String>
    )

    private fun httpCall(
        method: String,
        url: String,
        headers: Map<String, String> = emptyMap(),
        body: String? = null,
        cookieManager: CookieManager? = null,
        followRedirects: Boolean = true
    ): HttpRes {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 20_000
            readTimeout = 25_000
            instanceFollowRedirects = followRedirects
            headers.forEach { (k, v) -> setRequestProperty(k, v) }
            if (cookieManager != null) {
                val cookies = cookieManager.cookieStore.get(URI(url))
                if (cookies.isNotEmpty()) {
                    setRequestProperty("Cookie", cookies.joinToString("; ") { "${it.name}=${it.value}" })
                }
            }
            if (body != null) {
                doOutput = true
                outputStream.use { it.write(body.toByteArray(StandardCharsets.UTF_8)) }
            }
        }
        return try {
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = stream?.use {
                BufferedReader(InputStreamReader(it, StandardCharsets.UTF_8)).readText()
            }.orEmpty()

            val setCookies = mutableListOf<String>()
            conn.headerFields.forEach { (k, vals) ->
                if (k != null && k.equals("Set-Cookie", ignoreCase = true) && vals != null) {
                    setCookies.addAll(vals)
                }
            }
            if (cookieManager != null && setCookies.isNotEmpty()) {
                val uri = URI(url)
                setCookies.forEach { hdr ->
                    runCatching {
                        java.net.HttpCookie.parse(hdr).forEach { hc ->
                            cookieManager.cookieStore.add(uri, hc)
                        }
                    }
                }
            }
            val loc = conn.getHeaderField("Location")
            HttpRes(code, text, loc, setCookies)
        } finally {
            conn.disconnect()
        }
    }

    private fun extractCookie(setCookies: List<String>, name: String): String? {
        for (hdr in setCookies) {
            val match = Regex("""(?:^|;\s*)${Regex.escape(name)}=([^;]+)""").find(hdr)
            if (match != null) return match.groupValues[1]
        }
        return null
    }

    private fun parseLaravelError(raw: String): String {
        return runCatching {
            val obj = JSONObject(raw)
            val errs = obj.optJSONObject("errors")
            if (errs != null) {
                val parts = mutableListOf<String>()
                errs.keys().forEach { k ->
                    val v = errs.get(k)
                    if (v is JSONArray) {
                        for (i in 0 until v.length()) parts.add(v.getString(i))
                    } else {
                        parts.add(v.toString())
                    }
                }
                if (parts.isNotEmpty()) return parts.joinToString(" ")
            }
            obj.optString("message").takeIf { it.isNotBlank() }
                ?: obj.optString("error").takeIf { it.isNotBlank() }
                ?: "Неверный логин или пароль ETU ID."
        }.getOrElse { "Неверный логин или пароль ETU ID." }
    }

    private fun handleNative(method: String, path: String, bodyStr: String): Pair<Int, String> {
        if (path == "/api/native/info" && method == "GET") {
            val ver = runCatching {
                context.packageManager.getPackageInfo(context.packageName, 0).versionName ?: ""
            }.getOrDefault("")
            return 200 to JSONObject().apply {
                put("platform", "android")
                put("widget", true)
                put("notifications", true)
                put("version", ver)
            }.toString()
        }

        if (path == "/api/native/settings" && method == "GET") {
            val s = nativeStore.loadSettings()
            return 200 to JSONObject().apply {
                put("lessonReminders", s.lessonReminders)
                put("leadMinutes", s.leadMinutes)
                put("lkAlerts", s.lkAlerts)
                put("permission", NotificationHelper.permissionState(context))
            }.toString()
        }

        if (path == "/api/native/settings" && method == "POST") {
            val body = JSONObject(bodyStr.ifBlank { "{}" })
            val old = nativeStore.loadSettings()
            val updated = NativeSettings(
                lessonReminders = if (body.has("lessonReminders")) body.optBoolean("lessonReminders", old.lessonReminders) else old.lessonReminders,
                leadMinutes = if (body.has("leadMinutes")) NativeScheduleStore.clampLead(body.optInt("leadMinutes", old.leadMinutes)) else old.leadMinutes,
                lkAlerts = if (body.has("lkAlerts")) body.optBoolean("lkAlerts", old.lkAlerts) else old.lkAlerts
            )
            nativeStore.saveSettings(updated)

            if (updated.lkAlerts && !old.lkAlerts) {
                nativeStore.resetLkBaseline()
            }

            var perm = NotificationHelper.permissionState(context)
            if ((updated.lessonReminders || updated.lkAlerts) && perm != "granted" && requestNotifPermission != null) {
                requestNotifPermission.invoke()
                perm = "requested"
            }

            NotificationHelper.rescheduleAll(context)
            if (updated.lkAlerts && !old.lkAlerts && perm == "granted") {
                runCatching { checkLkAlerts() }
            }

            return 200 to JSONObject().apply {
                put("ok", true)
                put("permission", perm)
            }.toString()
        }

        if (path == "/api/native/sync" && method == "POST") {
            val body = JSONObject(bodyStr.ifBlank { "{}" })
            val rawLessons = body.optJSONArray("lessons")
                ?: return 400 to errJson("Некорректные данные расписания")
            val group = body.optString("group", "").trim()
            val lessons = ArrayList<NativeLesson>(rawLessons.length())
            val limit = minOf(rawLessons.length(), 2000)
            for (i in 0 until limit) {
                val d = rawLessons.optJSONObject(i) ?: continue
                val s = d.optLong("startMs", 0L)
                val e = d.optLong("endMs", 0L)
                if (e <= s) continue
                lessons.add(
                    NativeLesson(
                        id = d.optString("id", s.toString()),
                        startMs = s,
                        endMs = e,
                        title = d.optString("title", "").trim(),
                        kind = d.optString("kind", "").trim(),
                        room = d.optString("room", "").trim(),
                        teacher = d.optString("teacher", "").trim()
                    )
                )
            }
            lessons.sortBy { it.startMs }
            val rawExams = body.optJSONArray("exams")
            val exams = ArrayList<NativeExam>(rawExams?.length() ?: 0)
            if (rawExams != null) {
                val exLimit = minOf(rawExams.length(), 100)
                for (i in 0 until exLimit) {
                    val d = rawExams.optJSONObject(i) ?: continue
                    val ts = d.optLong("timestampMs", 0L)
                    if (ts <= 0L) continue
                    exams.add(
                        NativeExam(
                            id = d.optString("id", ts.toString()),
                            timestampMs = ts,
                            dateLabel = d.optString("dateLabel", "").trim(),
                            timeLabel = d.optString("timeLabel", "").trim(),
                            title = d.optString("title", "").trim(),
                            room = d.optString("room", "").trim(),
                            teacher = d.optString("teacher", "").trim()
                        )
                    )
                }
                exams.sortBy { it.timestampMs }
            }
            nativeStore.saveSchedule(
                NativeSchedule(
                    group = group,
                    updatedMs = System.currentTimeMillis(),
                    lessons = lessons,
                    exams = exams
                )
            )
            NextLessonWidgetProvider.updateAll(context)
            ExamCountdownWidgetProvider.updateAll(context)
            NotificationHelper.rescheduleAll(context)
            return 200 to JSONObject().apply {
                put("ok", true)
                put("count", lessons.size)
            }.toString()
        }

        if (path == "/api/native/test-notification" && method == "POST") {
            if (NotificationHelper.permissionState(context) != "granted") {
                return 200 to JSONObject().apply {
                    put("ok", false)
                    put("error", "Разрешите уведомления в настройках Android")
                }.toString()
            }
            val posted = NotificationHelper.postNotification(
                context = context,
                channelId = NotificationHelper.CHANNEL_LESSONS,
                id = 9999,
                title = "ЛЭТИ Пульс",
                body = "ЛЭТИ Пульс — уведомления работают"
            )
            return 200 to if (posted) """{"ok":true}""" else errJson("Не удалось показать уведомление")
        }

        if (path == "/api/native/download-file" && method == "POST") {
            val lk = lkCookie ?: return 401 to errJson("ЛК ЛЭТИ не подключён. Войдите заново через ETU ID.")
            val body = parseJsonObjectSafe(bodyStr)
            val rawUrl = body.optString("url", "")
            val targetUrl = validateLkFileUrl(rawUrl)
                ?: return 400 to errJson("Недопустимая ссылка на файл ЛК")
            val mode = body.optString("mode", "open").ifBlank { "open" }
            val dl = lkDownloadBytes(targetUrl, lk)
            val reqName = body.optString("name", "")
            val safeName = sanitizeFilename(reqName.ifBlank { dl.filename }, "file")
            return 200 to deliverBytesToDevice(dl.bytes, dl.contentType, safeName, openAfterSave = (mode != "save"))
        }

        if (path == "/api/native/save-file" && method == "POST") {
            val body = parseJsonObjectSafe(bodyStr)
            val rawName = body.optString("name", "file")
            val safeName = sanitizeFilename(rawName, "file")
            val rawType = body.optString("contentType", "application/octet-stream")
                .substringBefore(';').trim().lowercase()
            val ctype = when (rawType) {
                "text/calendar", "text/plain", "application/octet-stream" -> rawType
                else -> "application/octet-stream"
            }
            val b64 = body.optString("contentBase64", "")
            if (b64.isBlank()) return 400 to errJson("Пустое содержимое файла")
            val bytes = runCatching { Base64.decode(b64, Base64.DEFAULT) }.getOrNull()
                ?: return 400 to errJson("Некорректные данные файла")
            if (bytes.isEmpty() || bytes.size > 5 * 1024 * 1024) {
                return 400 to errJson("Недопустимый размер файла")
            }
            return 200 to deliverBytesToDevice(bytes, ctype, safeName, openAfterSave = true)
        }

        return 404 to errJson("Неизвестный маршрут")
    }

    private fun deliverBytesToDevice(
        bytes: ByteArray,
        contentType: String,
        safeName: String,
        openAfterSave: Boolean
    ): String {
        var savedDownloads = false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                put(MediaStore.Downloads.MIME_TYPE, contentType)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            if (uri != null) {
                runCatching {
                    resolver.openOutputStream(uri)?.use { it.write(bytes) }
                    values.clear()
                    values.put(MediaStore.Downloads.IS_PENDING, 0)
                    resolver.update(uri, values, null, null)
                    savedDownloads = true
                }.onFailure {
                    runCatching { resolver.delete(uri, null, null) }
                }
            }
        }

        var opened = false
        if (openAfterSave) {
            val shareDir = File(context.cacheDir, "shared_files").apply { mkdirs() }
            val outFile = File(shareDir, safeName)
            outFile.writeBytes(bytes)
            val fileUri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", outFile)
            val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(fileUri, contentType)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            opened = runCatching {
                context.startActivity(viewIntent)
                true
            }.getOrElse {
                runCatching {
                    val sendIntent = Intent(Intent.ACTION_SEND).apply {
                        type = contentType
                        putExtra(Intent.EXTRA_STREAM, fileUri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    val chooser = Intent.createChooser(sendIntent, safeName).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    context.startActivity(chooser)
                    true
                }.getOrDefault(false)
            }
        }

        return JSONObject().apply {
            put("ok", true)
            put("saved", savedDownloads)
            put("opened", opened)
            put("name", safeName)
        }.toString()
    }

    fun checkLkAlerts(): Boolean {
        if (!nativeStore.loadSettings().lkAlerts) return false
        val lk = lkCookie ?: return false
        if (NotificationHelper.permissionState(context) != "granted") return false

        val countersObj = runCatching {
            JSONObject(lkRequest("/api/profile/menu_counters", lk))
        }.getOrNull() ?: return false

        val msgs = countersObj.optJSONObject("messages_to")?.optInt("count")
        val anns = countersObj.optJSONObject("announcements")?.optInt("count")

        val notifsUnread: Int? = runCatching {
            val raw = lkRequest("/api/profile/notifications", lk).trim()
            val arr = when {
                raw.startsWith("[") -> JSONArray(raw)
                raw.startsWith("{") -> {
                    val obj = JSONObject(raw)
                    obj.optJSONArray("notifications") ?: obj.optJSONArray("data") ?: JSONArray()
                }
                else -> JSONArray()
            }
            var cnt = 0
            for (i in 0 until arr.length()) {
                val item = arr.optJSONObject(i) ?: continue
                if (item.isNull("read_at") || item.optString("read_at", "").isBlank()) cnt++
            }
            cnt
        }.getOrNull()

        if (nativeStore.updateCounterAndCheckGrowth("messages", msgs) && msgs != null) {
            NotificationHelper.postNotification(
                context, NotificationHelper.CHANNEL_LK, 2001,
                "Новое сообщение в ЛК", "Непрочитанных сообщений: $msgs"
            )
        }
        if (nativeStore.updateCounterAndCheckGrowth("announcements", anns) && anns != null) {
            NotificationHelper.postNotification(
                context, NotificationHelper.CHANNEL_LK, 2002,
                "Новое объявление", "Непрочитанных объявлений: $anns"
            )
        }
        if (nativeStore.updateCounterAndCheckGrowth("notifications", notifsUnread) && notifsUnread != null) {
            NotificationHelper.postNotification(
                context, NotificationHelper.CHANNEL_LK, 2003,
                "Новое уведомление ЛК", "Непрочитанных уведомлений: $notifsUnread"
            )
        }
        return true
    }

    private fun extractFirstUrl(raw: String): String? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        if (trimmed.lowercase().startsWith("http") && !trimmed.contains('\n') &&
            !trimmed.startsWith("{") && !trimmed.startsWith("[")
        ) {
            return trimmed
        }
        fun findIn(v: Any?): String? {
            return when (v) {
                is String -> v.trim().takeIf { it.lowercase().startsWith("http") }
                is JSONObject -> {
                    val keys = v.keys().asSequence().toList().sorted()
                    for (k in keys) {
                        val found = findIn(v.opt(k))
                        if (found != null) return found
                    }
                    null
                }
                is JSONArray -> {
                    for (i in 0 until v.length()) {
                        val found = findIn(v.opt(i))
                        if (found != null) return found
                    }
                    null
                }
                else -> null
            }
        }
        return runCatching {
            val parsed: Any = when {
                trimmed.startsWith("{") -> JSONObject(trimmed)
                trimmed.startsWith("[") -> JSONArray(trimmed)
                trimmed.startsWith("\"") -> JSONObject("{\"v\":$trimmed}").getString("v")
                else -> return@runCatching null
            }
            findIn(parsed)
        }.getOrNull()
    }

    private data class DownloadedFile(
        val bytes: ByteArray,
        val contentType: String,
        val filename: String
    )

    private fun validateLkFileUrl(raw: String): String? {
        val s = raw.trim()
        if (s.isEmpty() || s.any { it == '\r' || it == '\n' || it == '\u0000' }) return null
        val candidate = if (s.startsWith("/")) {
            if (s.startsWith("//")) return null
            "$LK_BASE$s"
        } else {
            s
        }
        return runCatching {
            val u = URI(candidate)
            val scheme = u.scheme?.lowercase() ?: return@runCatching null
            val host = u.host?.lowercase() ?: return@runCatching null
            if (scheme != "https" || host != "lk.etu.ru") return@runCatching null
            if (u.port != -1 && u.port != 443) return@runCatching null
            if (!u.userInfo.isNullOrEmpty()) return@runCatching null
            URI("https", null, "lk.etu.ru", -1, u.path ?: "/", u.query, null).toString()
        }.getOrNull()
    }

    private fun sanitizeFilename(name: String, fallback: String = "file"): String {
        val base = name.substringAfterLast('/').substringAfterLast('\\')
        val cleaned = base.replace(Regex("""[\\/:*?"<>|\r\n\t]+"""), "_").trim(' ', '.')
        return cleaned.ifEmpty { fallback }
    }

    private fun parseCdFilename(headerVal: String?): String? {
        if (headerVal.isNullOrBlank()) return null
        Regex("""filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;\s]+)""").find(headerVal)?.let { m ->
            val raw = m.groupValues[1].trim('"', '\'')
            return runCatching { URLDecoder.decode(raw, "UTF-8") }.getOrDefault(raw)
        }
        Regex("""filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)""").find(headerVal)?.let { m ->
            return (m.groupValues[1].ifEmpty { m.groupValues[2] }).trim()
        }
        return null
    }

    private fun tryRefreshLkSession(lkSess: String): Pair<Boolean, String> {
        return runCatching {
            val res = httpCall(
                method = "GET",
                url = "$LK_BASE/api/profile/current",
                headers = mapOf(
                    "Accept" to "application/json",
                    "X-Requested-With" to "XMLHttpRequest",
                    "Cookie" to "lk_etu_ru_session=$lkSess"
                )
            )
            if (res.code in 200..299) {
                val nc = extractCookie(res.setCookies, "lk_etu_ru_session")
                if (!nc.isNullOrBlank()) lkCookie = nc
                true to (nc?.ifBlank { null } ?: lkSess)
            } else {
                false to lkSess
            }
        }.getOrDefault(false to lkSess)
    }

    private fun lkDownloadBytes(urlStr: String, lkSess: String, maxBytes: Int = 12 * 1024 * 1024): DownloadedFile {
        fun runOnce(startSess: String): Pair<Boolean, DownloadedFile?> {
            var curUrl = urlStr
            var sess = startSess
            for (hop in 0 until 6) {
                val u = URI(curUrl)
                val isLk = u.scheme.equals("https", true) && u.host.equals("lk.etu.ru", true)
                val conn = (URL(curUrl).openConnection() as HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 20_000
                    readTimeout = 30_000
                    instanceFollowRedirects = false
                    setRequestProperty("Accept", "*/*")
                    if (isLk) {
                        setRequestProperty("Cookie", "lk_etu_ru_session=$sess")
                        setRequestProperty("Referer", "$LK_BASE/student")
                    }
                }
                try {
                    val code = conn.responseCode
                    val setCookies = mutableListOf<String>()
                    conn.headerFields.forEach { (k, vals) ->
                        if (k != null && k.equals("Set-Cookie", true)) {
                            vals.forEach { setCookies.add(it) }
                        }
                    }
                    if (isLk) {
                        extractCookie(setCookies, "lk_etu_ru_session")?.takeIf { it.isNotBlank() }?.let {
                            sess = it
                            lkCookie = it
                        }
                    }
                    if (code in listOf(301, 302, 303, 307, 308)) {
                        val loc = conn.getHeaderField("Location") ?: throw RuntimeException("Ошибка переадресации ($code)")
                        val nxt = URI(curUrl).resolve(loc)
                        val nhost = nxt.host?.lowercase().orEmpty()
                        val npath = nxt.path.orEmpty()
                        if (nhost == "id.etu.ru" || npath.contains("/etuid/auth") || npath.trimEnd('/') == "/login") {
                            return false to null
                        }
                        if (!nxt.scheme.equals("https", true) || !nxt.userInfo.isNullOrEmpty()) {
                            throw RuntimeException("Небезопасное перенаправление при загрузке файла.")
                        }
                        curUrl = nxt.toString()
                        continue
                    }
                    if (code == 401 || code == 403 || code == 419) {
                        return false to null
                    }
                    if (code !in 200..299) {
                        throw RuntimeException("LK File HTTP $code")
                    }
                    val stream = conn.inputStream
                    val baos = ByteArrayOutputStream()
                    val buf = ByteArray(16384)
                    var total = 0
                    while (true) {
                        val n = stream.read(buf)
                        if (n <= 0) break
                        total += n
                        if (total > maxBytes) {
                            throw RuntimeException("Файл слишком большой для предпросмотра/загрузки.")
                        }
                        baos.write(buf, 0, n)
                    }
                    val bytes = baos.toByteArray()
                    var ctype = conn.contentType?.substringBefore(';')?.trim()?.ifBlank { null } ?: "application/octet-stream"
                    if (ctype.contains("text/html", true) && isLk) {
                        val head = String(bytes, 0, minOf(bytes.size, 512), StandardCharsets.UTF_8).lowercase()
                        if ("id.etu.ru" in head || "/etuid/auth" in head) return false to null
                    }
                    val cdName = parseCdFilename(conn.getHeaderField("Content-Disposition"))
                    val urlName = runCatching { URLDecoder.decode(URI(curUrl).path.substringAfterLast('/'), "UTF-8") }.getOrDefault("")
                    val fname = sanitizeFilename(cdName ?: urlName, "file")
                    if (ctype == "application/octet-stream") {
                        val ext = fname.substringAfterLast('.', "").lowercase()
                        if (ext.isNotEmpty()) {
                            MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)?.let { ctype = it }
                        }
                    }
                    return true to DownloadedFile(bytes, ctype, fname)
                } finally {
                    conn.disconnect()
                }
            }
            throw RuntimeException("Слишком много перенаправлений при загрузке файла.")
        }

        val first = runOnce(lkSess)
        if (!first.first) {
            val (ok, renewed) = tryRefreshLkSession(lkSess)
            if (!ok) throw UnauthorizedException("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
            val second = runOnce(renewed)
            if (!second.first || second.second == null) {
                throw UnauthorizedException("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
            }
            return second.second!!
        }
        return first.second ?: throw RuntimeException("Не удалось загрузить файл")
    }

    private fun errJson(msg: String): String =
        JSONObject().put("error", msg).toString()

    private class UnauthorizedException(msg: String) : RuntimeException(msg)
    private class BadRequestException(msg: String) : RuntimeException(msg)
}
