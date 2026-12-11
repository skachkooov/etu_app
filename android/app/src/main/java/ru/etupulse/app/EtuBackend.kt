package ru.etupulse.app

import android.content.Context
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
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
import java.time.LocalDate
import java.util.concurrent.ConcurrentHashMap

class EtuBackend(context: Context) {

    companion object {
        private const val MOBILE_BASE = "https://digital.etu.ru/api/mobile"
        private const val DIGITAL_GENERAL_BASE = "https://digital.etu.ru/api/general"
        private const val ATTENDANCE_BASE = "https://digital.etu.ru/attendance/api"
        private const val ID_BASE = "https://api.id.etu.ru"
        private const val ID_PORTAL_BASE = "https://api.id.etu.ru/portal"
        private const val LK_BASE = "https://lk.etu.ru"
        private const val CACHE_TTL_MS = 300_000L
        private const val GROUP_STATS_TTL_MS = 60_000L
    }

    private val prefs = context.getSharedPreferences("etu_pulse_session", Context.MODE_PRIVATE)
    private val publicCache = ConcurrentHashMap<String, Pair<Long, String>>()
    private val groupStatsCache = ConcurrentHashMap<String, Pair<Long, String>>()

    private var attCookie: String?
        get() = prefs.getString("att_cookie", null)?.takeIf { it.isNotBlank() }
        set(value) {
            prefs.edit().apply {
                if (value.isNullOrBlank()) remove("att_cookie") else putString("att_cookie", value)
            }.apply()
        }

    private var lkCookie: String?
        get() = prefs.getString("lk_cookie", null)?.takeIf { it.isNotBlank() }
        set(value) {
            prefs.edit().apply {
                if (value.isNullOrBlank()) remove("lk_cookie") else putString("lk_cookie", value)
            }.apply()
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
                    200 to """{"ok":true}"""
                }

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

        if (path == "/api/lk/notifications/read" && method == "POST") {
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

        if (method != "GET") return 404 to errJson("Неизвестный маршрут")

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

        if (path == "/api/lk/gradebook") {
            val profile = JSONObject(lkRequest("/api/profile/current", lk))
            val educations = profile.optJSONArray("educations") ?: JSONArray()
            val reqEdu = uri.getQueryParameter("educationId")?.toIntOrNull()
            var eduId: Int? = reqEdu
            if (eduId == null && educations.length() > 0) {
                for (i in 0 until educations.length()) {
                    val ed = educations.getJSONObject(i)
                    val stId = ed.optJSONObject("dict_education_statuses")?.optInt("id", -1) ?: -1
                    if (stId == 1 || stId == 2) {
                        eduId = ed.optInt("id")
                        break
                    }
                }
                if (eduId == null) eduId = educations.getJSONObject(0).optInt("id")
            }
            val gradesJson = if (eduId != null) {
                JSONObject(lkRequest("/api/education/$eduId/grades", lk))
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
            var contracts = JSONArray(lkRequest("/api/hostel-accommodation-contracts", lk))
            if (contracts.length() == 0) {
                runCatching {
                    val alt = JSONArray(lkRequest("/api/hostel-contracts", lk))
                    if (alt.length() > 0) contracts = alt
                }
            }
            val enriched = JSONArray()
            for (i in 0 until contracts.length()) {
                val cObj = JSONObject(contracts.getJSONObject(i).toString())
                val cid = cObj.opt("id")
                val ops = if (cid != null) {
                    runCatching {
                        JSONObject(lkRequest("/api/hostel-accommodation-contracts/$cid/operations", lk))
                    }.getOrElse { JSONObject() }
                } else {
                    JSONObject()
                }
                cObj.put("operations", ops)
                enriched.put(cObj)
            }
            return 200 to JSONObject().put("contracts", enriched).toString()
        }

        if (path == "/api/lk/scholarships") {
            val paygrounds = JSONArray(lkRequest("/api/scholarships", lk))
            val items = JSONArray()
            val limit = minOf(paygrounds.length(), 5)
            for (i in 0 until limit) {
                val pg = JSONObject(paygrounds.getJSONObject(i).toString())
                val pid = pg.opt("id")
                val pays = if (pid != null) {
                    runCatching {
                        JSONArray(lkRequest("/api/scholarships/$pid/pays", lk))
                    }.getOrElse { JSONArray() }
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
                val cacheKey = "${cookie.hashCode()}:$groupId"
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
        var curUrl = cbUrl
        for (hop in 0 until 5) {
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
                if (URI(next).host == "digital.etu.ru") {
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

        var cur = cbUrl
        for (hop in 0 until 6) {
            val res = httpCall(
                method = "GET",
                url = cur,
                headers = mapOf("Accept" to "text/html,application/json"),
                cookieManager = lkCookies,
                followRedirects = false
            )
            if (res.code in listOf(301, 302, 303, 307, 308) && res.location != null) {
                val next = URI(cur).resolve(res.location).toString()
                if (URI(next).host == "lk.etu.ru") {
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

    private fun lkPatch(path: String, lkSess: String): String {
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

    private fun errJson(msg: String): String =
        JSONObject().put("error", msg).toString()

    private class UnauthorizedException(msg: String) : RuntimeException(msg)
    private class BadRequestException(msg: String) : RuntimeException(msg)
}
