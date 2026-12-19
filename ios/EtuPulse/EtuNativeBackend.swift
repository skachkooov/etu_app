import CryptoKit
import Foundation
import UIKit
import UniformTypeIdentifiers
import UserNotifications
import WidgetKit

private final class NoRedirectDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

actor EtuNativeBackend {
    static let shared = EtuNativeBackend()

    private let mobileBase = "https://digital.etu.ru/api/mobile"
    private let digitalGeneralBase = "https://digital.etu.ru/api/general"
    private let attendanceBase = "https://digital.etu.ru/attendance/api"
    private let idBase = "https://api.id.etu.ru"
    private let idPortalBase = "https://api.id.etu.ru/portal"
    private let lkBase = "https://lk.etu.ru"
    private let canteenMainURL = "http://latte.tvstend.ru/reklama"
    private let canteenDrinksURL = "http://latte.tvstend.ru/china4"
    private let releasesLatestURL = "https://github.com/skachkooov/etu_app/releases/latest"
    private let releasesBaseURL = "https://github.com/skachkooov/etu_app/releases"
    private var updateCache: (ts: Date, body: String)?
    private let updateTTL: TimeInterval = 6 * 60 * 60

    private let attCookieKey = "etu_att_session"
    private let lkCookieKey = "etu_lk_session"

    private var publicCache: [String: (ts: Date, body: String)] = [:]
    private var groupStatsCache: [String: (ts: Date, body: String)] = [:]
    private var canteenCache: (ts: Date, body: String)?
    private let publicTTL: TimeInterval = 300
    private let groupStatsTTL: TimeInterval = 60
    private let canteenTTL: TimeInterval = 1800

    private let noRedirectDelegate = NoRedirectDelegate()

    private lazy var manualSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieStorage = nil
        return URLSession(configuration: cfg)
    }()

    private lazy var noRedirectSession: URLSession = {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieStorage = nil
        return URLSession(configuration: cfg, delegate: noRedirectDelegate, delegateQueue: nil)
    }()

    private var attCookie: String? {
        get { KeychainStore.load(key: attCookieKey) }
        set { KeychainStore.save(newValue, key: attCookieKey) }
    }

    private var lkCookie: String? {
        get { KeychainStore.load(key: lkCookieKey) }
        set { KeychainStore.save(newValue, key: lkCookieKey) }
    }

    func handle(method: String, rawURL: String, bodyStr: String) async -> (Int, String) {
        do {
            let comps = URLComponents(string: rawURL)
            let path = comps?.path ?? rawURL
            let m = method.uppercased()

            if path == "/api/info" && m == "GET" {
                return (200, #"{"ips":[],"port":0,"native":true}"#)
            }

            if path == "/api/public/semester" && m == "GET" {
                return (200, try await cachedPublicGet(key: "semester", url: "\(mobileBase)/semester"))
            }

            if path == "/api/public/groups" && m == "GET" {
                return (200, try await cachedPublicGet(key: "groups", url: "\(mobileBase)/groups"))
            }

            if path == "/api/public/schedule" && m == "GET" {
                let grp = queryParam(comps, "group")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if grp.isEmpty { return (400, errJSON("Не указана группа")) }
                let enc = grp.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? grp
                return (200, try await cachedPublicGet(key: "sched:\(grp)", url: "\(mobileBase)/schedule?groupNumber=\(enc)"))
            }

            if path == "/api/public/exam" && m == "GET" {
                let grp = queryParam(comps, "group")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if grp.isEmpty { return (400, errJSON("Не указана группа")) }
                let enc = grp.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? grp
                return (200, try await cachedPublicGet(key: "exam:\(grp)", url: "\(mobileBase)/exam?groupNumber=\(enc)"))
            }

            if path == "/api/public/teachers" && m == "GET" {
                return (200, try await cachedPublicGet(
                    key: "teachers",
                    url: "\(digitalGeneralBase)/dicts/teachers?showOnlyHavingLessons=true&semesterSeasonId=current"
                ))
            }

            if path == "/api/public/teacher-schedule" && m == "GET" {
                let tid = queryParam(comps, "teacherId")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                if tid.isEmpty || tid.rangeOfCharacter(from: CharacterSet.decimalDigits.inverted) != nil {
                    return (400, errJSON("Не указан преподаватель"))
                }
                let enc = tid.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? tid
                return (200, try await cachedPublicGet(key: "tsched:\(tid)", url: "\(mobileBase)/schedule?anyTeacherId=\(enc)"))
            }

            if path == "/api/public/free-rooms" && m == "GET" {
                let dayRaw = (queryParam(comps, "day") ?? "0").trimmingCharacters(in: .whitespacesAndNewlines)
                let weekRaw = (queryParam(comps, "week") ?? "1").trimmingCharacters(in: .whitespacesAndNewlines)
                guard let dayIdx = Int(dayRaw), (0...5).contains(dayIdx) else {
                    return (400, errJSON("Некорректный день"))
                }
                let weekStr = (weekRaw == "2") ? "2" : "1"
                return (200, try await buildFreeRooms(dayIdx: dayIdx, weekStr: weekStr))
            }

            if path == "/api/canteen/menu" && m == "GET" {
                let force = queryParam(comps, "force") == "1"
                return (200, await fetchCanteenMenu(force: force))
            }

            if path == "/api/app/update" && m == "GET" {
                let force = queryParam(comps, "refresh") == "1"
                return (200, await checkAppUpdate(force: force))
            }

            if path == "/api/auth/me" && m == "GET" {
                guard let c = attCookie, !c.isEmpty else {
                    return (401, errJSON("Не авторизован"))
                }
                let raw = try await attendanceRequest(method: "GET", path: "/auth/current-user", cookie: c)
                var obj = parseDict(raw)
                guard obj["user"] != nil && !(obj["user"] is NSNull) else {
                    return (401, errJSON("Сессия недействительна"))
                }
                obj["lkConnected"] = (lkCookie != nil)
                return (200, stringify(obj))
            }

            if path == "/api/auth/login" && m == "POST" {
                let body = parseDict(bodyStr)
                let email = (body["email"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let password = body["password"] as? String ?? ""
                if email.isEmpty || password.isEmpty {
                    return (400, errJSON("Введите почту/логин ETU ID и пароль."))
                }
                let (newAtt, newLk, userObj) = try await etuIdLogin(email: email, password: password)
                attCookie = newAtt
                lkCookie = newLk
                EtuNotifications.resetLkBaseline()
                return (200, stringify(["user": userObj, "lkConnected": newLk != nil]))
            }

            if path == "/api/auth/cookie" && m == "POST" {
                let body = parseDict(bodyStr)
                var rawVal = (body["cookie"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if rawVal.hasPrefix("connect.digital-attendance="), let eq = rawVal.firstIndex(of: "=") {
                    rawVal = String(rawVal[rawVal.index(after: eq)...]).trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if rawVal.isEmpty {
                    return (400, errJSON("Вставьте значение cookie connect.digital-attendance."))
                }
                if !isValidCookieToken(rawVal) {
                    return (400, errJSON("Некорректный формат cookie (уберите лишние символы и переносы строк)."))
                }
                let raw = try await attendanceRequest(method: "GET", path: "/auth/current-user", cookie: rawVal)
                let obj = parseDict(raw)
                guard let userObj = obj["user"], !(userObj is NSNull) else {
                    return (401, errJSON("Cookie недействительна."))
                }
                attCookie = rawVal
                return (200, stringify(["user": userObj, "lkConnected": lkCookie != nil]))
            }

            if path == "/api/auth/logout" && m == "POST" {
                if let c = attCookie {
                    _ = try? await attendanceRequest(method: "GET", path: "/auth/logout", cookie: c)
                }
                attCookie = nil
                lkCookie = nil
                EtuNotifications.resetLkBaseline()
                return (200, #"{"ok":true}"#)
            }

            if path.hasPrefix("/api/native/") {
                return await handleNative(method: m, path: path, bodyStr: bodyStr)
            }

            if path.hasPrefix("/api/lk/") {
                return try await handleLK(method: m, path: path, comps: comps, bodyStr: bodyStr)
            }

            if path.hasPrefix("/api/attendance/") {
                return try await handleAttendance(method: m, path: path, comps: comps, bodyStr: bodyStr)
            }

            return (404, errJSON("Неизвестный маршрут"))
        } catch let e as BackendError {
            switch e {
            case .unauthorized(let msg): return (401, errJSON(msg))
            case .badRequest(let msg): return (400, errJSON(msg))
            case .upstream(let msg): return (502, errJSON(msg))
            }
        } catch {
            return (502, errJSON(error.localizedDescription))
        }
    }

    // MARK: - Attendance Routes

    private func handleAttendance(
        method: String,
        path: String,
        comps: URLComponents?,
        bodyStr: String
    ) async throws -> (Int, String) {
        guard let c = attCookie, !c.isEmpty else {
            throw BackendError.unauthorized("Требуется вход через ETU ID")
        }

        if path == "/api/attendance/check-in" && method == "GET" {
            let d = queryParam(comps, "date")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let suffix = d.isEmpty ? "" : "?date=\(d.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? d)"
            return (200, try await attendanceRequest(method: "GET", path: "/schedule/check-in\(suffix)", cookie: c))
        }

        if path.hasPrefix("/api/attendance/leader/") {
            let lessonId = path.replacingOccurrences(of: "/api/attendance/leader/", with: "").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let encId = lessonId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? lessonId
            if method == "GET" {
                let gid = queryParam(comps, "groupId")?.trimmingCharacters(in: .whitespacesAndNewlines)
                return (200, try await enrichLeaderStudents(cookie: c, lessonId: lessonId, groupId: gid))
            }
            if method == "POST" {
                return (200, try await attendanceRequest(method: "POST", path: "/schedule/check-in/leader/\(encId)", cookie: c, body: bodyStr))
            }
        }

        if path == "/api/attendance/leader-group" && method == "GET" {
            return (200, try await attendanceRequest(method: "GET", path: "/schedule/changes/leader/my-group", cookie: c))
        }

        if path == "/api/attendance/leader-transfers" {
            if method == "GET" {
                return (200, try await attendanceRequest(method: "GET", path: "/schedule/changes/leader", cookie: c))
            }
            if method == "DELETE" {
                let raw = try await attendanceRequest(method: "GET", path: "/schedule/changes/leader", cookie: c)
                let arr = parseArray(raw)
                if let first = arr.first as? [String: Any],
                   let user = first["user"] as? [String: Any],
                   let uid = user["id"] {
                    let ids = arr.compactMap { ($0 as? [String: Any])?["lessonInstanceId"] }.map { "\($0)" }
                    let payload = stringify(["user": ["id": uid], "lessonInstanceId": ids])
                    _ = try await attendanceRequest(method: "DELETE", path: "/schedule/changes/leader", cookie: c, body: payload)
                }
                return (200, #"{"ok":true}"#)
            }
            if method == "POST" {
                let body = parseDict(bodyStr)
                guard let userId = body["userId"] as? Int,
                      let startStr = body["startDate"] as? String,
                      let endStr = body["endDate"] as? String,
                      let startD = parseYMD(startStr),
                      let endD = parseYMD(endStr) else {
                    throw BackendError.badRequest("Некорректные даты или пользователь.")
                }
                if endD < startD {
                    throw BackendError.badRequest("Дата окончания раньше даты начала.")
                }

                // Revoke existing active transfer
                let rawExisting = try await attendanceRequest(method: "GET", path: "/schedule/changes/leader", cookie: c)
                let existing = parseArray(rawExisting)
                if let first = existing.first as? [String: Any],
                   let user = first["user"] as? [String: Any],
                   let oldUid = user["id"] {
                    let oldIds = existing.compactMap { ($0 as? [String: Any])?["lessonInstanceId"] }.map { "\($0)" }
                    let delBody = stringify(["user": ["id": oldUid], "lessonInstanceId": oldIds])
                    _ = try await attendanceRequest(method: "DELETE", path: "/schedule/changes/leader", cookie: c, body: delBody)
                }

                let cal = moscowCalendar()
                var anchors: [String] = []
                var cur = startD
                while cur <= endD {
                    anchors.append(formatYMD(cur))
                    cur = cal.date(byAdding: .day, value: 7, to: cur) ?? endD.addingTimeInterval(1)
                }
                let endYMD = formatYMD(endD)
                if !anchors.contains(endYMD) { anchors.append(endYMD) }

                var seen = Set<String>()
                var collected: [String] = []
                for anchor in anchors {
                    let rawWeek = try await attendanceRequest(method: "GET", path: "/schedule/check-in?date=\(anchor)", cookie: c)
                    for itemAny in parseArray(rawWeek) {
                        guard let item = itemAny as? [String: Any], let idVal = item["id"] else { continue }
                        let lid = "\(idVal)"
                        if seen.contains(lid) { continue }
                        let stRaw = String((item["start"] as? String ?? "").prefix(10))
                        if stRaw >= startStr && stRaw <= endStr {
                            seen.insert(lid)
                            collected.append(lid)
                        }
                    }
                }
                if collected.isEmpty {
                    throw BackendError.badRequest("В выбранные даты занятий не найдено.")
                }
                let grantBody = stringify(["user": ["id": userId], "lessonInstanceId": collected])
                _ = try await attendanceRequest(method: "POST", path: "/schedule/changes/leader", cookie: c, body: grantBody)
                return (200, try await attendanceRequest(method: "GET", path: "/schedule/changes/leader", cookie: c))
            }
        }

        if path == "/api/attendance/stats/student" && method == "GET" {
            return (200, try await attendanceRequest(method: "GET", path: "/schedule/stats/student", cookie: c))
        }

        if path.hasPrefix("/api/attendance/stats/group/") && method == "GET" {
            let gid = path.replacingOccurrences(of: "/api/attendance/stats/group/", with: "").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            let enc = gid.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? gid
            return (200, try await attendanceRequest(method: "GET", path: "/schedule/stats/group/\(enc)", cookie: c))
        }

        if path == "/api/attendance/pacs" && method == "GET" {
            let sortQ = #"{"time":"desc"}"#.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
            return (200, try await attendanceRequest(method: "GET", path: "/integrations/user-access/me?limit=40&offset=0&sort=\(sortQ)", cookie: c))
        }

        return (404, errJSON("Неизвестный маршрут"))
    }

    // MARK: - LK Routes

    private func handleLK(method: String, path: String, comps: URLComponents?, bodyStr: String) async throws -> (Int, String) {
        guard let lk = lkCookie, !lk.isEmpty else {
            throw BackendError.unauthorized("ЛК ЛЭТИ не подключён. Войдите заново через ETU ID.")
        }

        if method == "POST" {
            if path == "/api/lk/notifications/read" {
                let body = parseDict(bodyStr)
                let nid = (body["id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let target: String
                if !nid.isEmpty {
                    let enc = nid.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? nid
                    target = "/api/profile/notifications/read/\(enc)"
                } else {
                    target = "/api/profile/notifications/read"
                }
                _ = try await lkPatch(path: target, lkCookie: lk)
                return (200, #"{"ok":true}"#)
            }

            if path == "/api/lk/messages/send" {
                let body = parseDict(bodyStr)
                let toStr: String
                if let toInt = body["to"] as? Int {
                    toStr = String(toInt)
                } else {
                    toStr = (body["to"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                }
                let content = (body["content"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if toStr.isEmpty || toStr.rangeOfCharacter(from: CharacterSet.decimalDigits.inverted) != nil || content.isEmpty {
                    return (400, errJSON("Укажите получателя и текст сообщения."))
                }
                let res = try await lkPostForm(path: "/api/message/send", lkCookie: lk, form: ["to": toStr, "content": content])
                return (200, res)
            }

            if path == "/api/lk/announcements/read" {
                let body = parseDict(bodyStr)
                let aidStr: String
                if let aidInt = body["id"] as? Int {
                    aidStr = String(aidInt)
                } else {
                    aidStr = (body["id"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                }
                if aidStr.isEmpty || aidStr.rangeOfCharacter(from: CharacterSet.decimalDigits.inverted) != nil {
                    return (400, errJSON("Не указано объявление"))
                }
                let enc = aidStr.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? aidStr
                _ = try await lkPatch(path: "/api/user-announcement/\(enc)/read", lkCookie: lk)
                return (200, #"{"ok":true}"#)
            }

            return (404, errJSON("Неизвестный маршрут"))
        }

        guard method == "GET" else { return (404, errJSON("Неизвестный маршрут")) }

        if path == "/api/lk/file" {
            let rawUrl = queryParam(comps, "url") ?? ""
            guard let targetUrl = validateLkFileUrl(rawUrl) else {
                return (400, errJSON("Недопустимая ссылка на файл ЛК"))
            }
            let dl = try await lkDownloadData(urlString: targetUrl, lkCookie: lk)
            let reqName = queryParam(comps, "name") ?? ""
            let safeName = sanitizeFilename(reqName.isEmpty ? dl.filename : reqName, fallback: "file")
            let b64 = dl.data.base64EncodedString()
            return (200, stringify([
                "name": safeName,
                "contentType": dl.contentType,
                "base64": b64
            ]))
        }

        if path == "/api/lk/counters" {
            let raw = parseDict(try await lkRequest(path: "/api/profile/menu_counters", lkCookie: lk))
            let msgs = (raw["messages_to"] as? [String: Any])?["count"] as? Int ?? 0
            let anns = (raw["announcements"] as? [String: Any])?["count"] as? Int ?? 0
            return (200, stringify(["messages": msgs, "announcements": anns, "raw": raw]))
        }

        if path == "/api/lk/messages" {
            let page = max(1, Int(queryParam(comps, "page") ?? "1") ?? 1)
            let profile = parseDict(try await lkRequest(path: "/api/profile/current", lkCookie: lk))
            let myId: Any = profile["id"] ?? (profile["user"] as? [String: Any])?["id"] ?? NSNull()
            let raw = try await lkRequest(path: "/api/message/dialogs?current_page=\(page)&page_size=25", lkCookie: lk)
            let (pag, dialogs) = parsePaginatedPair(raw, fallbackKey: "dialogs")
            return (200, stringify(["myUserId": myId, "pagination": pag, "dialogs": dialogs]))
        }

        if path.hasPrefix("/api/lk/messages/dialog/") {
            let uid = path.replacingOccurrences(of: "/api/lk/messages/dialog/", with: "").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            if uid.isEmpty || uid.rangeOfCharacter(from: CharacterSet.decimalDigits.inverted) != nil {
                return (400, errJSON("Не указан собеседник"))
            }
            let page = max(1, Int(queryParam(comps, "page") ?? "1") ?? 1)
            let contactRaw = (try? await lkRequest(path: "/api/contact-list/contact-info/\(uid)", lkCookie: lk)) ?? "{}"
            let contact = parseDict(contactRaw)
            let raw = try await lkRequest(path: "/api/message/with-user/\(uid)?id=\(uid)&current_page=\(page)&page_size=20", lkCookie: lk)
            let (pag, msgs) = parsePaginatedPair(raw, fallbackKey: "messages")
            return (200, stringify(["contact": contact, "pagination": pag, "messages": msgs]))
        }

        if path == "/api/lk/announcements" {
            let page = max(1, Int(queryParam(comps, "page") ?? "1") ?? 1)
            let raw = try await lkRequest(path: "/api/user-announcement?current_page=\(page)&page_size=30", lkCookie: lk)
            let (pag, items) = parsePaginatedPair(raw, fallbackKey: "announcements")
            var unread = 0
            for item in items {
                if let dict = item as? [String: Any], (dict["is_read"] as? Int) == 0 {
                    unread += 1
                }
            }
            return (200, stringify(["pagination": pag, "announcements": items, "unreadCount": unread]))
        }

        if path == "/api/lk/notifications" {
            let raw = try await lkRequest(path: "/api/profile/notifications", lkCookie: lk)
            let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            let notifs: [Any]
            if trimmed.hasPrefix("[") {
                notifs = parseArray(trimmed)
            } else {
                let obj = parseDict(trimmed)
                notifs = (obj["notifications"] as? [Any]) ?? (obj["data"] as? [Any]) ?? []
            }
            var unread = 0
            for item in notifs {
                guard let dict = item as? [String: Any] else { continue }
                let ra = dict["read_at"]
                if ra == nil || ra is NSNull || ((ra as? String)?.isEmpty == true) {
                    unread += 1
                }
            }
            return (200, stringify(["notifications": notifs, "unreadCount": unread]))
        }

        if path == "/api/lk/profile" {
            return (200, try await lkRequest(path: "/api/profile/current", lkCookie: lk))
        }

        if path == "/api/lk/max-link" {
            let raw = try await lkRequest(path: "/api/profile/messenger-max-edu-group-link", lkCookie: lk)
            let obj = parseDict(raw)
            let groupName = obj["edu_group_name"] as? String
            let url = extractFirstURL(raw)
            var out: [String: Any] = ["url": url ?? NSNull()]
            if let groupName, !groupName.isEmpty {
                out["groupName"] = groupName
            }
            return (200, stringify(out))
        }

        if path == "/api/lk/medical" {
            let profile = parseDict(try await lkRequest(path: "/api/profile/current", lkCookie: lk))
            guard let uidAny = profile["id"] ?? (profile["user"] as? [String: Any])?["id"] else {
                return (200, stringify(["active": [], "entries": [], "exemption": NSNull()]))
            }
            let uid = "\(uidAny)"
            let encUid = uid.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? uid
            let activeRaw: String
            do {
                activeRaw = try await lkRequest(path: "/api/medical-document/active/user/\(encUid)?page=1", lkCookie: lk)
            } catch BackendError.unauthorized(let msg) {
                throw BackendError.unauthorized(msg)
            } catch {
                activeRaw = ""
            }
            let entriesRaw: String
            do {
                entriesRaw = try await lkRequest(path: "/api/medical-document/user/\(encUid)?page=1", lkCookie: lk)
            } catch BackendError.unauthorized(let msg) {
                throw BackendError.unauthorized(msg)
            } catch {
                entriesRaw = ""
            }

            let rawActiveArr = parseArrayFlexible(activeRaw, keys: ["data"]).compactMap { $0 as? [String: Any] }
            let active = rawActiveArr.filter { ($0["id"] as? Int) != -1 }
            let entries = parseArrayFlexible(entriesRaw, keys: ["data"]).compactMap { $0 as? [String: Any] }
                .filter { ($0["id"] as? Int) != -1 }
            var exemption: Any = NSNull()
            for first in rawActiveArr {
                if let st = first["student"] as? [String: Any],
                   let ex = st["fluorography_medical_exemption"], !(ex is NSNull) {
                    exemption = ex
                    break
                } else if let wk = first["worker"] as? [String: Any],
                          let ex = wk["fluorography_medical_exemption"], !(ex is NSNull) {
                    exemption = ex
                    break
                }
            }
            return (200, stringify([
                "active": active,
                "entries": entries,
                "exemption": exemption
            ]))
        }

        if path == "/api/lk/gradebook" {
            let profile = parseDict(try await lkRequest(path: "/api/profile/current", lkCookie: lk))
            let educations = profile["educations"] as? [[String: Any]] ?? []
            var eduId: Int? = queryParam(comps, "educationId").flatMap { Int($0) }
            if eduId == nil {
                if let active = educations.first(where: {
                    let st = ($0["dict_education_statuses"] as? [String: Any])?["id"] as? Int
                    return st == 1 || st == 2
                }) {
                    eduId = active["id"] as? Int
                } else {
                    eduId = educations.first?["id"] as? Int
                }
            }
            var gradesObj: [String: Any] = [:]
            if let eduId {
                do {
                    gradesObj = parseDict(try await lkRequest(path: "/api/education/\(eduId)/grades", lkCookie: lk))
                } catch BackendError.unauthorized(let msg) {
                    throw BackendError.unauthorized(msg)
                } catch {
                    gradesObj = [:]
                }
            }
            return (200, stringify([
                "educations": educations,
                "educationId": eduId ?? NSNull(),
                "grades": (gradesObj["grades"] as? [Any]) ?? [],
                "regradeTickets": (gradesObj["regrade_tickets"] as? [Any]) ?? []
            ]))
        }

        if path == "/api/lk/hostel" {
            var contracts: [Any] = []
            do {
                let raw = try await lkRequest(path: "/api/hostel-accommodation-contracts", lkCookie: lk)
                contracts = parseArrayFlexible(raw, keys: ["data", "contracts"])
            } catch BackendError.unauthorized(let msg) {
                throw BackendError.unauthorized(msg)
            } catch {
                contracts = []
            }
            if contracts.isEmpty {
                do {
                    let altRaw = try await lkRequest(path: "/api/hostel-contracts", lkCookie: lk)
                    contracts = parseArrayFlexible(altRaw, keys: ["data", "contracts"])
                } catch BackendError.unauthorized(let msg) {
                    throw BackendError.unauthorized(msg)
                } catch {
                    contracts = []
                }
            }
            var enriched: [[String: Any]] = []
            for item in contracts {
                guard var dict = item as? [String: Any] else { continue }
                var ops: Any = [:]
                if let cid = dict["id"], !(cid is NSNull) {
                    let cidStr = "\(cid)".trimmingCharacters(in: .whitespacesAndNewlines)
                    if !cidStr.isEmpty {
                        do {
                            let opsRaw = try await lkRequest(path: "/api/hostel-accommodation-contracts/\(cidStr)/operations", lkCookie: lk)
                            ops = parseDict(opsRaw)
                        } catch BackendError.unauthorized(let msg) {
                            throw BackendError.unauthorized(msg)
                        } catch {
                            ops = [:]
                        }
                    }
                }
                dict["operations"] = ops
                enriched.append(dict)
            }
            return (200, stringify(["contracts": enriched]))
        }

        if path == "/api/lk/scholarships" {
            let paygrounds: [Any]
            do {
                let raw = try await lkRequest(path: "/api/scholarships", lkCookie: lk)
                paygrounds = parseArrayFlexible(raw, keys: ["data", "scholarships"])
            } catch BackendError.unauthorized(let msg) {
                throw BackendError.unauthorized(msg)
            } catch {
                paygrounds = []
            }
            var items: [[String: Any]] = []
            for pgAny in paygrounds.prefix(5) {
                guard var pg = pgAny as? [String: Any] else { continue }
                var pays: [Any] = []
                if let pid = pg["id"], !(pid is NSNull) {
                    let pidStr = "\(pid)".trimmingCharacters(in: .whitespacesAndNewlines)
                    if !pidStr.isEmpty {
                        do {
                            let paysRaw = try await lkRequest(path: "/api/scholarships/\(pidStr)/pays", lkCookie: lk)
                            pays = parseArrayFlexible(paysRaw, keys: ["data", "pays"])
                        } catch BackendError.unauthorized(let msg) {
                            throw BackendError.unauthorized(msg)
                        } catch {
                            pays = []
                        }
                    }
                }
                pg["pays"] = pays
                items.append(pg)
            }
            return (200, stringify(["scholarships": items]))
        }

        return (404, errJSON("Неизвестный маршрут LK"))
    }

    // MARK: - Native Routes (settings, widget sync, notifications)

    private func handleNative(method: String, path: String, bodyStr: String) async -> (Int, String) {
        if path == "/api/native/info" && method == "GET" {
            let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
            return (200, stringify([
                "platform": "ios",
                "widget": true,
                "notifications": true,
                "version": version
            ]))
        }

        if path == "/api/native/settings" && method == "GET" {
            let s = NativeSettingsStore.load()
            let permission = await EtuNotifications.permission()
            return (200, stringify([
                "lessonReminders": s.lessonReminders,
                "leadMinutes": s.leadMinutes,
                "lkAlerts": s.lkAlerts,
                "permission": permission
            ]))
        }

        if path == "/api/native/settings" && method == "POST" {
            let body = parseDict(bodyStr)
            let old = NativeSettingsStore.load()
            var s = old
            if let v = body["lessonReminders"] as? Bool { s.lessonReminders = v }
            if let v = body["lkAlerts"] as? Bool { s.lkAlerts = v }
            if let v = numberValue(body["leadMinutes"]) {
                s.leadMinutes = NativeSettingsStore.clampLead(Int(v.rounded()))
            }
            NativeSettingsStore.save(s)

            var granted: Bool
            if s.lessonReminders || s.lkAlerts {
                granted = await EtuNotifications.requestPermission()
            } else {
                granted = await EtuNotifications.permission() == "granted"
            }

            await ReminderScheduler.shared.reschedule()

            if s.lkAlerts && !old.lkAlerts {
                // Первый запуск только запоминает базу значений.
                EtuNotifications.resetLkBaseline()
            }
            EtuNotifications.scheduleLkRefreshIfEnabled()
            if s.lkAlerts && !old.lkAlerts {
                _ = await checkLkAlerts()
            }

            return (200, stringify(["ok": true, "permission": granted ? "granted" : "denied"]))
        }

        if path == "/api/native/sync" && method == "POST" {
            let body = parseDict(bodyStr)
            guard let rawLessons = body["lessons"] as? [Any] else {
                return (400, errJSON("Некорректные данные расписания"))
            }
            let group = (body["group"] as? String) ?? (body["group"] as? NSNumber)?.stringValue ?? ""

            var lessons: [SharedLesson] = []
            for item in rawLessons.prefix(2000) {
                guard let d = item as? [String: Any],
                      let s = numberValue(d["startMs"]),
                      let e = numberValue(d["endMs"]),
                      e > s else { continue }
                let id = (d["id"] as? String) ?? (d["id"] as? NSNumber)?.stringValue ?? String(Int64(s))
                lessons.append(SharedLesson(
                    id: id,
                    startMs: s,
                    endMs: e,
                    title: (d["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                    kind: (d["kind"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                    room: (d["room"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                    teacher: (d["teacher"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                ))
            }
            lessons.sort { $0.startMs < $1.startMs }

            var exams: [SharedExam] = []
            if let rawExams = body["exams"] as? [Any] {
                for item in rawExams.prefix(100) {
                    guard let d = item as? [String: Any],
                          let ts = numberValue(d["timestampMs"]),
                          ts > 0 else { continue }
                    let id = (d["id"] as? String) ?? (d["id"] as? NSNumber)?.stringValue ?? String(Int64(ts))
                    exams.append(SharedExam(
                        id: id,
                        timestampMs: ts,
                        dateLabel: (d["dateLabel"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                        timeLabel: (d["timeLabel"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                        title: (d["title"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                        room: (d["room"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                        teacher: (d["teacher"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    ))
                }
                exams.sort { $0.timestampMs < $1.timestampMs }
            }

            let schedule = SharedSchedule(
                group: group,
                updatedMs: Date().timeIntervalSince1970 * 1000.0,
                lessons: lessons,
                exams: exams
            )
            guard SharedStore.save(schedule) else {
                return (500, errJSON("Не удалось сохранить расписание"))
            }
            WidgetCenter.shared.reloadAllTimelines()
            await ReminderScheduler.shared.reschedule()
            return (200, stringify(["ok": true, "count": lessons.count]))
        }

        if path == "/api/native/test-notification" && method == "POST" {
            var perm = await EtuNotifications.permission()
            if perm == "unknown" {
                _ = await EtuNotifications.requestPermission()
                perm = await EtuNotifications.permission()
            }
            guard perm == "granted" else {
                return (200, stringify(["ok": false, "error": "Уведомления запрещены в настройках iOS"]))
            }
            let posted = await EtuNotifications.post(
                id: "etu.test",
                title: "ЛЭТИ Пульс",
                body: "ЛЭТИ Пульс — уведомления работают",
                delay: 2
            )
            if posted { return (200, #"{"ok":true}"#) }
            return (200, stringify(["ok": false, "error": "Не удалось запланировать уведомление"]))
        }

        if path == "/api/native/download-file" && method == "POST" {
            guard let lk = lkCookie, !lk.isEmpty else {
                return (401, errJSON("ЛК ЛЭТИ не подключён. Войдите заново через ETU ID."))
            }
            let body = parseDict(bodyStr)
            let rawUrl = (body["url"] as? String) ?? ""
            guard let targetUrl = validateLkFileUrl(rawUrl) else {
                return (400, errJSON("Недопустимая ссылка на файл ЛК"))
            }
            do {
                let dl = try await lkDownloadData(urlString: targetUrl, lkCookie: lk)
                let reqName = (body["name"] as? String) ?? ""
                let safeName = sanitizeFilename(reqName.isEmpty ? dl.filename : reqName, fallback: "file")
                let tmpURL = FileManager.default.temporaryDirectory.appendingPathComponent(safeName)
                try dl.data.write(to: tmpURL, options: .atomic)
                await MainActor.run {
                    Self.presentShareSheet(for: tmpURL)
                }
                return (200, stringify(["ok": true, "name": safeName]))
            } catch BackendError.unauthorized(let msg) {
                return (401, errJSON(msg))
            } catch {
                return (502, errJSON(error.localizedDescription))
            }
        }

        if path == "/api/native/save-file" && method == "POST" {
            let body = parseDict(bodyStr)
            let reqName = (body["name"] as? String) ?? "file"
            let safeName = sanitizeFilename(reqName, fallback: "file")
            let b64 = (body["contentBase64"] as? String) ?? ""
            guard !b64.isEmpty, let data = Data(base64Encoded: b64),
                  !data.isEmpty, data.count <= 5 * 1024 * 1024 else {
                return (400, errJSON("Некорректные данные или размер файла"))
            }
            do {
                let tmpURL = FileManager.default.temporaryDirectory.appendingPathComponent(safeName)
                try data.write(to: tmpURL, options: .atomic)
                await MainActor.run {
                    Self.presentShareSheet(for: tmpURL)
                }
                return (200, stringify(["ok": true, "name": safeName]))
            } catch {
                return (500, errJSON(error.localizedDescription))
            }
        }

        return (404, errJSON("Неизвестный маршрут"))
    }

    /// Фоновая проверка ЛК (BGAppRefreshTask): сравнивает счётчики с сохранёнными и показывает локальные уведомления.
    /// Первый запуск (нет сохранённой базы) только запоминает значения. Ошибки и 401 пропускаются молча.
    func checkLkAlerts() async -> Bool {
        guard NativeSettingsStore.load().lkAlerts,
              let lk = lkCookie, !lk.isEmpty else { return false }

        guard let countersRaw = try? await lkRequest(path: "/api/profile/menu_counters", lkCookie: lk) else {
            return false
        }
        let counters = parseDict(countersRaw)
        let msgs = intValue((counters["messages_to"] as? [String: Any])?["count"])
        let anns = intValue((counters["announcements"] as? [String: Any])?["count"])

        var notifUnread: Int?
        if let notifRaw = try? await lkRequest(path: "/api/profile/notifications", lkCookie: lk) {
            let trimmed = notifRaw.trimmingCharacters(in: .whitespacesAndNewlines)
            let items: [Any]
            if trimmed.hasPrefix("[") {
                items = parseArray(trimmed)
            } else {
                let obj = parseDict(trimmed)
                items = (obj["notifications"] as? [Any]) ?? (obj["data"] as? [Any]) ?? []
            }
            var unread = 0
            for item in items {
                guard let dict = item as? [String: Any] else { continue }
                let ra = dict["read_at"]
                if ra == nil || ra is NSNull || ((ra as? String)?.isEmpty == true) {
                    unread += 1
                }
            }
            notifUnread = unread
        }

        if Task.isCancelled { return false }

        let msgsGrew = counterGrew(key: EtuNotifications.lkMessagesKey, value: msgs)
        let annsGrew = counterGrew(key: EtuNotifications.lkAnnouncementsKey, value: anns)
        let notifsGrew = counterGrew(key: EtuNotifications.lkNotificationsKey, value: notifUnread)

        if msgsGrew, let msgs {
            _ = await EtuNotifications.post(
                id: "etu.lk.messages",
                title: "Новое сообщение в ЛК",
                body: "Непрочитанных сообщений: \(msgs)",
                delay: nil
            )
        }
        if annsGrew, let anns {
            _ = await EtuNotifications.post(
                id: "etu.lk.announcements",
                title: "Новое объявление",
                body: "Непрочитанных объявлений: \(anns)",
                delay: nil
            )
        }
        if notifsGrew, let notifUnread {
            _ = await EtuNotifications.post(
                id: "etu.lk.notifications",
                title: "Новое уведомление ЛК",
                body: "Непрочитанных уведомлений: \(notifUnread)",
                delay: nil
            )
        }
        return true
    }

    /// Сохраняет новое значение; true, если значение выросло относительно ранее сохранённой базы.
    private func counterGrew(key: String, value: Int?) -> Bool {
        guard let value else { return false }
        let d = UserDefaults.standard
        let hadBase = d.object(forKey: key) != nil
        let old = d.integer(forKey: key)
        d.set(value, forKey: key)
        return hadBase && value > old
    }

    private func intValue(_ any: Any?) -> Int? {
        if let n = any as? NSNumber { return n.intValue }
        if let s = any as? String { return Int(s.trimmingCharacters(in: .whitespacesAndNewlines)) }
        return nil
    }

    private func numberValue(_ any: Any?) -> Double? {
        if let n = any as? NSNumber { return n.doubleValue }
        if let s = any as? String { return Double(s.trimmingCharacters(in: .whitespacesAndNewlines)) }
        return nil
    }

    /// Первая строка, начинающаяся с http, найденная рекурсивно в JSON (или сам ответ, если это строка/голый URL).
    private func extractFirstURL(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return nil }
        if trimmed.lowercased().hasPrefix("http") && !trimmed.contains("\n") && !trimmed.hasPrefix("{") && !trimmed.hasPrefix("[") {
            return trimmed
        }
        guard let data = trimmed.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else {
            return nil
        }
        return findURL(in: obj)
    }

    private func findURL(in value: Any) -> String? {
        if let s = value as? String {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.lowercased().hasPrefix("http") ? t : nil
        }
        if let dict = value as? [String: Any] {
            for key in dict.keys.sorted() {
                if let found = dict[key].flatMap({ findURL(in: $0) }) { return found }
            }
            return nil
        }
        if let arr = value as? [Any] {
            for item in arr {
                if let found = findURL(in: item) { return found }
            }
        }
        return nil
    }

    // MARK: - Hint Enrichment

    private func enrichLeaderStudents(cookie: String, lessonId: String, groupId: String?) async throws -> String {
        let encId = lessonId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? lessonId
        let baseRaw = try await attendanceRequest(method: "GET", path: "/schedule/check-in/leader/\(encId)", cookie: cookie)
        var baseObj = parseDict(baseRaw)
        var users = baseObj["users"] as? [[String: Any]] ?? []
        var hints: [Int: (teacher: Bool, access: Bool?)] = [:]

        if let groupId, !groupId.isEmpty {
            let cacheKey = "\(sha256Hex(cookie)):\(groupId)"
            let rawStats: String?
            if let entry = groupStatsCache[cacheKey], Date().timeIntervalSince(entry.ts) < groupStatsTTL {
                rawStats = entry.body
            } else if let fresh = try? await attendanceRequest(
                method: "GET",
                path: "/schedule/stats/group/\(groupId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? groupId)",
                cookie: cookie
            ) {
                groupStatsCache[cacheKey] = (Date(), fresh)
                rawStats = fresh
            } else {
                rawStats = nil
            }

            if let rawStats {
                let statsObj = parseDict(rawStats)
                let lessons = statsObj["lessons"] as? [[String: Any]] ?? []
                outer: for les in lessons {
                    let insts = les["lessonInstances"] as? [[String: Any]] ?? []
                    for inst in insts {
                        if let iid = inst["id"], "\(iid)" == lessonId {
                            let reps = inst["userLessonInstanceReports"] as? [[String: Any]] ?? []
                            for rep in reps {
                                let uid = (rep["userId"] as? Int) ?? ((rep["user"] as? [String: Any])?["id"] as? Int)
                                if let uid {
                                    let tr = (rep["teacherReported"] as? Bool) ?? false
                                    let ar = rep["accessReported"] as? Bool
                                    hints[uid] = (tr, ar)
                                }
                            }
                            break outer
                        }
                    }
                }
            }
        }

        if !hints.isEmpty {
            for idx in users.indices {
                if let u = users[idx]["user"] as? [String: Any], let uid = u["id"] as? Int, let h = hints[uid] {
                    users[idx]["teacherReported"] = h.teacher
                    if let ar = h.access {
                        users[idx]["accessReported"] = ar
                    }
                }
            }
        }
        baseObj["users"] = users
        baseObj["hasHints"] = !hints.isEmpty
        return stringify(baseObj)
    }

    // MARK: - ETU ID OAuth2 + LK SSO

    private func etuIdLogin(email: String, password: String) async throws -> (String, String?, Any) {
        // 1. Start OAuth on digital.etu.ru
        let startRes = try await performHTTP(
            session: noRedirectSession,
            method: "GET",
            urlString: "\(attendanceBase)/auth/etuid"
        )
        guard let authorizeLocation = startRes.location,
              let initCookie = cookieValue(from: startRes.cookies, name: "connect.digital-attendance") else {
            throw BackendError.upstream("Не удалось начать авторизацию через ETU ID.")
        }
        var attSession = initCookie
        let oauthQuery = URLComponents(string: authorizeLocation)?.percentEncodedQuery ?? ""

        // 2. Initialize CSRF + session on api.id.etu.ru with explicit cookie jar
        var idCookies: [String: String] = [:]
        let baseIdHeaders = [
            "Accept": "application/json",
            "Origin": "https://id.etu.ru",
            "Referer": "https://id.etu.ru/",
            "X-App-Locale": "ru"
        ]

        let initRes = try await performHTTP(
            session: manualSession,
            method: "GET",
            urlString: "\(idBase)/initialize",
            headers: idHeaders(baseIdHeaders, jar: idCookies)
        )
        updateCookieJar(&idCookies, from: initRes.cookies)
        var csrfToken = parseDict(initRes.body)["token"] as? String ?? ""
        if csrfToken.isEmpty {
            throw BackendError.upstream("Не удалось получить CSRF-токен ETU ID.")
        }

        // 3. Submit credentials
        let loginPayload = stringify([
            "email": email,
            "password": password,
            "remember": true,
            "_token": csrfToken
        ])
        let loginRes = try await performHTTP(
            session: manualSession,
            method: "POST",
            urlString: "\(idBase)/auth/login",
            headers: idHeaders(baseIdHeaders, jar: idCookies, isPost: true, csrfFallback: csrfToken),
            body: loginPayload
        )
        updateCookieJar(&idCookies, from: loginRes.cookies)
        if !(200..<300).contains(loginRes.status) {
            throw BackendError.unauthorized(parseLaravelError(loginRes.body))
        }

        // Refresh CSRF token
        if let refRes = try? await performHTTP(
            session: manualSession,
            method: "GET",
            urlString: "\(idBase)/initialize",
            headers: idHeaders(baseIdHeaders, jar: idCookies)
        ) {
            updateCookieJar(&idCookies, from: refRes.cookies)
            if let newTok = parseDict(refRes.body)["token"] as? String, !newTok.isEmpty {
                csrfToken = newTok
            }
        }

        // 4. OAuth authorize on api.id.etu.ru/portal
        guard let cbUrl = try await resolveOAuthCallback(
            oauthQuery: oauthQuery,
            idCookies: &idCookies,
            baseHeaders: baseIdHeaders,
            csrfToken: &csrfToken
        ) else {
            throw BackendError.upstream("ETU ID не вернул ссылку перенаправления.")
        }

        // 5. Deliver code to digital.etu.ru
        guard isAllowedHttpsURL(cbUrl, expectedHost: "digital.etu.ru") else {
            throw BackendError.upstream("ETU ID вернул недопустимый адрес перенаправления.")
        }
        var curURL = cbUrl
        for _ in 0..<5 {
            guard isAllowedHttpsURL(curURL, expectedHost: "digital.etu.ru") else { break }
            let cbRes = try await performHTTP(
                session: noRedirectSession,
                method: "GET",
                urlString: curURL,
                headers: [
                    "Cookie": "connect.digital-attendance=\(attSession)",
                    "Accept": "text/html,application/json"
                ]
            )
            if let nc = cookieValue(from: cbRes.cookies, name: "connect.digital-attendance") {
                attSession = nc
            }
            if (300..<400).contains(cbRes.status), let loc = cbRes.location,
               let base = URL(string: curURL), let next = URL(string: loc, relativeTo: base)?.absoluteURL,
               isAllowedHttpsURL(next.absoluteString, expectedHost: "digital.etu.ru") {
                curURL = next.absoluteString
                continue
            }
            break
        }

        // 6. Verify user session
        let userEnv = parseDict(try await attendanceRequest(method: "GET", path: "/auth/current-user", cookie: attSession))
        guard let userObj = userEnv["user"], !(userObj is NSNull) else {
            throw BackendError.upstream("Сессия не подтверждена сервером ЛЭТИ.")
        }

        // 7. Non-fatal LK SSO
        let lkSess = try? await lkEtuIdSso(idCookies: &idCookies, baseHeaders: baseIdHeaders, csrfToken: &csrfToken)
        return (attSession, lkSess, userObj)
    }

    private func idHeaders(
        _ base: [String: String],
        jar: [String: String],
        isPost: Bool = false,
        csrfFallback: String? = nil
    ) -> [String: String] {
        var headers = base
        let cHdr = cookieHeader(jar)
        if !cHdr.isEmpty {
            headers["Cookie"] = cHdr
        }
        if isPost {
            headers["Content-Type"] = "application/json"
            if let xsrf = jar["XSRF-TOKEN"], !xsrf.isEmpty {
                headers["X-XSRF-TOKEN"] = xsrf.removingPercentEncoding ?? xsrf
            } else if let csrfFallback, !csrfFallback.isEmpty {
                headers["X-CSRF-TOKEN"] = csrfFallback
            }
        }
        return headers
    }

    private func resolveOAuthCallback(
        oauthQuery: String,
        idCookies: inout [String: String],
        baseHeaders: [String: String],
        csrfToken: inout String
    ) async throws -> String? {
        let getRes = try await performHTTP(
            session: manualSession,
            method: "GET",
            urlString: "\(idPortalBase)/oauth/authorize?\(oauthQuery)",
            headers: idHeaders(baseHeaders, jar: idCookies)
        )
        updateCookieJar(&idCookies, from: getRes.cookies)
        if !(200..<300).contains(getRes.status) {
            throw BackendError.upstream("Ошибка OAuth ETU ID (\(getRes.status))")
        }
        let oauthData = parseDict(getRes.body)
        if (oauthData["status"] as? String) == "redirect" {
            return oauthData["redirect"] as? String
        }
        guard let inner = oauthData["data"] as? [String: Any],
              let st = inner["state"] as? String,
              let cid = (inner["client"] as? [String: Any])?["id"],
              let atok = inner["auth_token"] as? String else {
            throw BackendError.upstream("ETU ID запросил дополнительное подтверждение.")
        }
        let approvePayload = stringify([
            "state": st,
            "client_id": cid,
            "auth_token": atok,
            "_token": csrfToken
        ])
        let postRes = try await performHTTP(
            session: manualSession,
            method: "POST",
            urlString: "\(idPortalBase)/oauth/authorize",
            headers: idHeaders(baseHeaders, jar: idCookies, isPost: true, csrfFallback: csrfToken),
            body: approvePayload
        )
        updateCookieJar(&idCookies, from: postRes.cookies)
        if !(200..<300).contains(postRes.status) {
            throw BackendError.upstream("Ошибка подтверждения OAuth ETU ID (\(postRes.status)): \(String(postRes.body.prefix(120)))")
        }
        return parseDict(postRes.body)["redirect"] as? String
    }

    private func lkEtuIdSso(
        idCookies: inout [String: String],
        baseHeaders: [String: String],
        csrfToken: inout String
    ) async throws -> String? {
        var lkCookies: [String: String] = [:]

        let initRes = try await performHTTP(
            session: noRedirectSession,
            method: "GET",
            urlString: "\(lkBase)/etuid/auth/initialize?force=1"
        )
        updateCookieJar(&lkCookies, from: initRes.cookies)
        guard let authLoc = initRes.location else { return nil }
        let lkQuery = URLComponents(string: authLoc)?.percentEncodedQuery ?? ""
        guard let cbUrl = try await resolveOAuthCallback(
            oauthQuery: lkQuery,
            idCookies: &idCookies,
            baseHeaders: baseHeaders,
            csrfToken: &csrfToken
        ), isAllowedHttpsURL(cbUrl, expectedHost: "lk.etu.ru") else { return nil }

        var curURL = cbUrl
        for _ in 0..<6 {
            guard isAllowedHttpsURL(curURL, expectedHost: "lk.etu.ru") else { break }
            var hdrs = ["Accept": "text/html,application/json"]
            let cHdr = cookieHeader(lkCookies)
            if !cHdr.isEmpty { hdrs["Cookie"] = cHdr }
            let res = try await performHTTP(
                session: noRedirectSession,
                method: "GET",
                urlString: curURL,
                headers: hdrs
            )
            updateCookieJar(&lkCookies, from: res.cookies)
            if (300..<400).contains(res.status), let loc = res.location,
               let base = URL(string: curURL), let next = URL(string: loc, relativeTo: base)?.absoluteURL,
               isAllowedHttpsURL(next.absoluteString, expectedHost: "lk.etu.ru") {
                curURL = next.absoluteString
                continue
            }
            break
        }

        guard let lkSess = lkCookies["lk_etu_ru_session"], !lkSess.isEmpty else { return nil }
        _ = try await lkRequest(path: "/api/profile/current", lkCookie: lkSess)
        return lkSess
    }

    // MARK: - HTTP Helpers

    private func cachedPublicGet(key: String, url: String) async throws -> String {
        if let entry = publicCache[key], Date().timeIntervalSince(entry.ts) < publicTTL {
            return entry.body
        }
        let res = try await performHTTP(
            session: manualSession,
            method: "GET",
            urlString: url,
            headers: ["Accept": "application/json"]
        )
        guard (200..<300).contains(res.status) else {
            throw BackendError.upstream("HTTP \(res.status) при загрузке расписания")
        }
        publicCache[key] = (Date(), res.body)
        return res.body
    }

    private func attendanceRequest(method: String, path: String, cookie: String, body: String? = nil) async throws -> String {
        var headers = [
            "Accept": "application/json",
            "Cookie": "connect.digital-attendance=\(cookie)"
        ]
        if body != nil { headers["Content-Type"] = "application/json" }
        let res = try await performHTTP(
            session: manualSession,
            method: method,
            urlString: "\(attendanceBase)\(path)",
            headers: headers,
            body: body
        )
        if res.status == 401 || res.status == 403 {
            throw BackendError.unauthorized("Сессия истекла или требуется авторизация.")
        }
        guard (200..<300).contains(res.status) else {
            throw BackendError.upstream("HTTP \(res.status): \(String(res.body.prefix(200)))")
        }
        return res.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "{}" : res.body
    }

    private func lkRequest(path: String, lkCookie: String) async throws -> String {
        let headers = [
            "Accept": "application/json",
            "X-Requested-With": "XMLHttpRequest",
            "Cookie": "lk_etu_ru_session=\(lkCookie)"
        ]
        let res = try await performHTTP(
            session: manualSession,
            method: "GET",
            urlString: "\(lkBase)\(path)",
            headers: headers
        )
        if res.status == 401 || res.status == 403 {
            throw BackendError.unauthorized("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        }
        guard (200..<300).contains(res.status) else {
            throw BackendError.upstream("LK HTTP \(res.status): \(String(res.body.prefix(200)))")
        }
        return res.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "{}" : res.body
    }

    private func buildFreeRooms(dayIdx: Int, weekStr: String) async throws -> String {
        let cacheKey = "freerooms:\(dayIdx):\(weekStr)"
        if let entry = publicCache[cacheKey], Date().timeIntervalSince(entry.ts) < publicTTL {
            return entry.body
        }

        let dayCodes = ["MON", "TUE", "WED", "THU", "FRI", "SAT"]
        let dayCode = dayCodes[dayIdx]
        let audsRaw = try await cachedPublicGet(key: "auditoriums", url: "\(digitalGeneralBase)/dicts/auditoriums")
        let schedRaw = try await cachedPublicGet(key: "daysched:\(dayCode)", url: "\(mobileBase)/schedule?weekDay=\(dayCode)")

        let auds = parseArray(audsRaw)
        let daySched = parseDict(schedRaw)
        let dayKey = String(dayIdx)

        var busyMap: [String: [[String: Any]]] = [:]
        var seenSlots: [String: Set<String>] = [:]

        for (_, gAny) in daySched {
            guard let gDict = gAny as? [String: Any],
                  let days = gDict["days"] as? [String: Any],
                  let dayObj = days[dayKey] as? [String: Any],
                  let lessons = dayObj["lessons"] as? [[String: Any]] else { continue }
            for l in lessons {
                let lw = (l["week"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !lw.isEmpty && lw != "0" && lw != weekStr { continue }
                let rm = (l["room"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if rm.isEmpty { continue }
                let s = (l["start_time"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let e = (l["end_time"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                guard let ss = (l["start_time_seconds"] as? Int) ?? parseHhmmSec(s),
                      let es = (l["end_time_seconds"] as? Int) ?? parseHhmmSec(e) else { continue }
                let slotKey = "\(s)|\(e)"
                if seenSlots[rm]?.contains(slotKey) == true { continue }
                seenSlots[rm, default: []].insert(slotKey)
                busyMap[rm, default: []].append([
                    "s": s,
                    "e": e,
                    "ss": ss,
                    "es": es,
                    "n": l["name"] as? String ?? "",
                    "t": l["subjectType"] as? String ?? ""
                ])
            }
        }

        var roomItems: [(building: Int, name: String, dict: [String: Any])] = []
        for aAny in auds {
            guard let a = aAny as? [String: Any] else { continue }
            let types = (a["auditoriumTypes"] as? [Any] ?? []).compactMap { $0 as? String }
            if types.contains("Fake") { continue }
            let dispRaw = (a["displayName"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let numRaw = (a["number"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            guard let rmDisp = (dispRaw?.isEmpty == false ? dispRaw : numRaw), !rmDisp.isEmpty else { continue }
            let busyRaw = busyMap[rmDisp] ?? (numRaw != nil ? busyMap[numRaw!] : nil) ?? []
            let busySorted = busyRaw.sorted { (($0["ss"] as? Int) ?? 0) < (($1["ss"] as? Int) ?? 0) }
            let bld = a["buildingId"] as? Int ?? 0
            let item: [String: Any] = [
                "name": rmDisp,
                "building": bld,
                "capacity": a["capacity"] ?? NSNull(),
                "types": types,
                "comment": a["comment"] as? String ?? "",
                "dept": (a["departmentOwner"] as? Bool) ?? false,
                "repair": (a["repair"] as? Bool) ?? false,
                "reserve": (a["reserve"] as? Bool) ?? false,
                "busy": busySorted
            ]
            roomItems.append((bld, rmDisp, item))
        }

        roomItems.sort {
            if $0.building != $1.building { return $0.building < $1.building }
            return $0.name < $1.name
        }
        let resultStr = stringify([
            "day": dayIdx,
            "week": weekStr,
            "rooms": roomItems.map { $0.dict }
        ])
        publicCache[cacheKey] = (Date(), resultStr)
        return resultStr
    }

    // MARK: - Canteen Menu (latte.tvstend.ru)

    private func cleanHtmlText(_ fragment: String) -> String {
        guard !fragment.isEmpty else { return "" }
        var s = fragment.replacingOccurrences(of: "<[^>]+>", with: " ", options: .regularExpression)
        let entities: [(String, String)] = [
            ("&nbsp;", " "), ("&amp;", "&"), ("&quot;", "\""), ("&lt;", "<"), ("&gt;", ">"),
            ("&laquo;", "«"), ("&raquo;", "»"), ("&mdash;", "—"), ("&ndash;", "–"), ("&#039;", "'"), ("&apos;", "'")
        ]
        for (ent, rep) in entities {
            s = s.replacingOccurrences(of: ent, with: rep, options: .caseInsensitive)
        }
        return s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private func firstCapture(_ text: String, pattern: String, group: Int = 1) -> String? {
        guard let re = try? NSRegularExpression(pattern: pattern, options: [.dotMatchesLineSeparators, .caseInsensitive]) else {
            return nil
        }
        let ns = text as NSString
        guard let match = re.firstMatch(in: text, range: NSRange(location: 0, length: ns.length)),
              group < match.numberOfRanges else {
            return nil
        }
        let r = match.range(at: group)
        guard r.location != NSNotFound else { return nil }
        return ns.substring(with: r)
    }

    private func extractDivBlocks(_ src: String, markerPattern: String) -> [(pos: Int, block: String)] {
        guard let markerRe = try? NSRegularExpression(pattern: markerPattern, options: [.caseInsensitive]),
              let divRe = try? NSRegularExpression(pattern: "<(/?)div\\b[^>]*>", options: [.caseInsensitive]) else {
            return []
        }
        let ns = src as NSString
        let fullRange = NSRange(location: 0, length: ns.length)
        var blocks: [(Int, String)] = []
        for m in markerRe.matches(in: src, range: fullRange) {
            let pos = m.range.location
            var depth = 0
            var cursor = pos
            var endPos = ns.length
            while cursor < ns.length {
                guard let nxt = divRe.firstMatch(in: src, range: NSRange(location: cursor, length: ns.length - cursor)) else {
                    break
                }
                let isClose = ns.substring(with: nxt.range(at: 1)) == "/"
                if isClose {
                    depth -= 1
                    if depth <= 0 {
                        endPos = nxt.range.location + nxt.range.length
                        break
                    }
                } else {
                    depth += 1
                }
                cursor = nxt.range.location + nxt.range.length
            }
            blocks.append((pos, ns.substring(with: NSRange(location: pos, length: endPos - pos))))
        }
        return blocks
    }

    private func parseTvstendHtml(_ htmlText: String, screenKey: String, defaultCat: String) -> [[String: Any]] {
        var src = htmlText
        if let commentRe = try? NSRegularExpression(pattern: "<!--.*?-->", options: [.dotMatchesLineSeparators]) {
            src = commentRe.stringByReplacingMatches(in: src, range: NSRange(location: 0, length: (src as NSString).length), withTemplate: " ")
        }
        if let scriptRe = try? NSRegularExpression(pattern: "<(script|style)\\b[^>]*>.*?</\\1>", options: [.dotMatchesLineSeparators, .caseInsensitive]) {
            src = scriptRe.stringByReplacingMatches(in: src, range: NSRange(location: 0, length: (src as NSString).length), withTemplate: " ")
        }

        var tokens: [(pos: Int, kind: String, val: String)] = []
        if let h4Re = try? NSRegularExpression(pattern: "<h4([^>]*)>(.*?)</h4>", options: [.dotMatchesLineSeparators, .caseInsensitive]) {
            let ns = src as NSString
            for hm in h4Re.matches(in: src, range: NSRange(location: 0, length: ns.length)) {
                let attrs = ns.substring(with: hm.range(at: 1))
                if attrs.range(of: "\\beng\\b", options: [.regularExpression, .caseInsensitive]) != nil {
                    continue
                }
                let title = cleanHtmlText(ns.substring(with: hm.range(at: 2)))
                if !title.isEmpty {
                    tokens.append((hm.range.location, "cat", title))
                }
            }
        }

        let bludoPattern = "<div\\b[^>]*class=[\"'][^\"']*\\bbludo\\b[^\"']*[\"'][^>]*>"
        for item in extractDivBlocks(src, markerPattern: bludoPattern) {
            tokens.append((item.pos, "item", item.block))
        }
        tokens.sort { $0.pos < $1.pos }

        var catOrder: [String] = []
        var catItems: [String: [[String: Any]]] = [:]
        var catSeen: [String: Set<String>] = [:]
        var currentCat = defaultCat

        for tok in tokens {
            if tok.kind == "cat" {
                currentCat = tok.val
                continue
            }
            let block = tok.val
            var name = cleanHtmlText(firstCapture(block, pattern: "<h2[^>]*>(.*?)</h2>") ?? "")
            if name.isEmpty,
               let wrap = firstCapture(block, pattern: "<div\\b[^>]*class=[\"'][^\"']*\\bname\\b[^\"']*[\"'][^>]*>(.*?)</div>") {
                let strippedP = wrap.replacingOccurrences(of: "<p\\b[^>]*>.*?</p>", with: " ", options: .regularExpression)
                name = cleanHtmlText(strippedP)
            }
            if name.isEmpty || name.lowercased() == "нет данных" { continue }

            var desc = cleanHtmlText(firstCapture(block, pattern: "<p\\b[^>]*>(.*?)</p>") ?? "")
            if desc.lowercased() == name.lowercased() { desc = "" }
            let weight = cleanHtmlText(firstCapture(block, pattern: "class=[\"'][^\"']*\\b(?:massa|gr)\\b[^\"']*[\"'][^>]*>(.*?)</div>") ?? "")
            let kcal = cleanHtmlText(firstCapture(block, pattern: "class=[\"'][^\"']*\\bkalor\\b[^\"']*[\"'][^>]*>(.*?)</div>") ?? "")
            var price = cleanHtmlText(firstCapture(block, pattern: "<h3[^>]*>(.*?)</h3>") ?? "")
            if price.isEmpty {
                price = cleanHtmlText(firstCapture(block, pattern: "class=[\"'][^\"']*\\b(?:price|price-qr|cen)\\b[^\"']*[\"'][^>]*>(.*?)</") ?? "")
            }

            if catItems[currentCat] == nil {
                catOrder.append(currentCat)
                catItems[currentCat] = []
                catSeen[currentCat] = []
            }
            let dedupKey = "\(name.lowercased())|\(price)"
            if catSeen[currentCat]?.contains(dedupKey) == true { continue }
            catSeen[currentCat]?.insert(dedupKey)
            catItems[currentCat]?.append([
                "name": name,
                "desc": desc,
                "weight": weight,
                "kcal": kcal,
                "price": price
            ])
        }

        var result: [[String: Any]] = []
        for (idx, title) in catOrder.enumerated() {
            guard let items = catItems[title], !items.isEmpty else { continue }
            result.append([
                "id": "\(screenKey)_\(idx)",
                "screen": screenKey,
                "title": title,
                "items": items
            ])
        }
        return result
    }

    private func fetchCanteenMenu(force: Bool) async -> String {
        if !force, let cached = canteenCache, Date().timeIntervalSince(cached.ts) < canteenTTL {
            var obj = parseDict(cached.body)
            obj["cached"] = true
            obj["stale"] = false
            return stringify(obj)
        }

        let screens: [(key: String, url: String, defCat: String)] = [
            ("main", canteenMainURL, "Основное меню"),
            ("drinks", canteenDrinksURL, "Напитки")
        ]
        var categories: [[String: Any]] = []
        var successCount = 0
        for sc in screens {
            if let res = try? await performHTTP(
                session: manualSession,
                method: "GET",
                urlString: sc.url,
                headers: ["User-Agent": "EtuPulse/1.0", "Accept": "text/html"]
            ), (200..<300).contains(res.status) {
                successCount += 1
                categories.append(contentsOf: parseTvstendHtml(res.body, screenKey: sc.key, defaultCat: sc.defCat))
            }
        }

        if successCount == 0, let cached = canteenCache {
            var obj = parseDict(cached.body)
            obj["cached"] = true
            obj["stale"] = true
            obj["note"] = "Табло временно недоступно — показано меню из последнего кэша."
            return stringify(obj)
        }

        let offline = (successCount == 0)
        let empty = categories.isEmpty
        let note: String
        if offline {
            note = "Табло буфета временно недоступно."
        } else if empty {
            note = "На онлайн-табло буфета сейчас нет активного меню — обычно оно отображается в рабочие часы."
        } else {
            note = ""
        }

        let payloadStr = stringify([
            "updatedAt": ISO8601DateFormatter().string(from: Date()),
            "cached": false,
            "stale": false,
            "empty": empty,
            "offline": offline,
            "note": note,
            "sourceUrl": "http://latte.tvstend.ru/",
            "fallbackUrls": [
                "main": canteenMainURL,
                "drinks": canteenDrinksURL
            ],
            "categories": categories
        ])
        if !offline {
            canteenCache = (Date(), payloadStr)
        }
        return payloadStr
    }

    private func parseHhmmSec(_ raw: String) -> Int? {
        let parts = raw.trimmingCharacters(in: .whitespacesAndNewlines).split(separator: ":")
        guard parts.count == 2, let h = Int(parts[0]), let m = Int(parts[1]) else { return nil }
        return h * 3600 + m * 60
    }

    private func parsePaginatedPair(_ raw: String, fallbackKey: String) -> ([String: Any], [Any]) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.hasPrefix("[") {
            let arr = parseArray(trimmed)
            let pag = (arr.first as? [String: Any]) ?? [:]
            let items = arr.count > 1 ? ((arr[1] as? [Any]) ?? []) : []
            return (pag, items)
        }
        if trimmed.hasPrefix("{") {
            let obj = parseDict(trimmed)
            let pag = (obj["pagination"] as? [String: Any]) ?? [:]
            let items = (obj[fallbackKey] as? [Any]) ?? (obj["data"] as? [Any]) ?? []
            return (pag, items)
        }
        return ([:], [])
    }

    private func lkCsrfHeaders(lkCookie: String) async throws -> [String: String] {
        let preRes = try await performHTTP(
            session: manualSession,
            method: "GET",
            urlString: "\(lkBase)/api/profile/menu_counters",
            headers: [
                "Accept": "application/json",
                "X-Requested-With": "XMLHttpRequest",
                "Cookie": "lk_etu_ru_session=\(lkCookie)"
            ]
        )
        if preRes.status == 401 || preRes.status == 403 {
            throw BackendError.unauthorized("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        }
        let actualSession = cookieValue(from: preRes.cookies, name: "lk_etu_ru_session") ?? lkCookie
        let xsrfRaw = cookieValue(from: preRes.cookies, name: "XSRF-TOKEN")
        var cookieStr = "lk_etu_ru_session=\(actualSession)"
        var headers: [String: String] = [
            "Accept": "application/json",
            "X-Requested-With": "XMLHttpRequest",
            "Origin": lkBase,
            "Referer": "\(lkBase)/student"
        ]
        if let xsrfRaw, !xsrfRaw.isEmpty {
            cookieStr += "; XSRF-TOKEN=\(xsrfRaw)"
            headers["X-XSRF-TOKEN"] = xsrfRaw.removingPercentEncoding ?? xsrfRaw
        }
        headers["Cookie"] = cookieStr
        return headers
    }

    private func lkPatch(path: String, lkCookie: String) async throws -> String {
        let headers = try await lkCsrfHeaders(lkCookie: lkCookie)
        let res = try await performHTTP(
            session: manualSession,
            method: "PATCH",
            urlString: "\(lkBase)\(path)",
            headers: headers
        )
        if res.status == 401 || res.status == 403 {
            throw BackendError.unauthorized("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        }
        guard (200..<300).contains(res.status) else {
            throw BackendError.upstream("LK HTTP \(res.status): \(String(res.body.prefix(200)))")
        }
        return res.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "{}" : res.body
    }

    private func lkPostForm(path: String, lkCookie: String, form: [String: String]) async throws -> String {
        var headers = try await lkCsrfHeaders(lkCookie: lkCookie)
        headers["Content-Type"] = "application/x-www-form-urlencoded; charset=utf-8"
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-._~")
        let bodyStr = form.map { k, v in
            let ek = k.addingPercentEncoding(withAllowedCharacters: allowed) ?? k
            let ev = v.addingPercentEncoding(withAllowedCharacters: allowed) ?? v
            return "\(ek)=\(ev)"
        }.joined(separator: "&")
        let res = try await performHTTP(
            session: manualSession,
            method: "POST",
            urlString: "\(lkBase)\(path)",
            headers: headers,
            body: bodyStr
        )
        if res.status == 401 || res.status == 403 {
            throw BackendError.unauthorized("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        }
        guard (200..<300).contains(res.status) else {
            throw BackendError.upstream("LK HTTP \(res.status): \(String(res.body.prefix(200)))")
        }
        return res.body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "{}" : res.body
    }

    private struct HTTPResult {
        let status: Int
        let body: String
        let location: String?
        let cookies: [HTTPCookie]
    }

    private func performHTTP(
        session: URLSession,
        method: String,
        urlString: String,
        headers: [String: String] = [:],
        body: String? = nil
    ) async throws -> HTTPResult {
        guard let url = URL(string: urlString) else {
            throw BackendError.badRequest("Некорректный URL")
        }
        var req = URLRequest(url: url, timeoutInterval: 25)
        req.httpMethod = method
        req.httpShouldHandleCookies = false
        for (k, v) in headers {
            req.setValue(v, forHTTPHeaderField: k)
        }
        if let body {
            req.httpBody = body.data(using: .utf8)
        }
        let (data, response) = try await session.data(for: req)
        let http = response as? HTTPURLResponse
        let status = http?.statusCode ?? 0
        let text = String(data: data, encoding: .utf8) ?? ""
        let loc = http?.value(forHTTPHeaderField: "Location")
        var strHeaders: [String: String] = [:]
        if let http {
            for (k, v) in http.allHeaderFields {
                strHeaders["\(k)"] = "\(v)"
            }
        }
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: strHeaders, for: url)
        return HTTPResult(status: status, body: text, location: loc, cookies: cookies)
    }

    // MARK: - Utilities

    private func queryParam(_ comps: URLComponents?, _ name: String) -> String? {
        comps?.queryItems?.first(where: { $0.name == name })?.value
    }

    private func cookieValue(from cookies: [HTTPCookie], name: String) -> String? {
        cookies.last(where: { $0.name == name && !$0.value.isEmpty })?.value
    }

    private func updateCookieJar(_ jar: inout [String: String], from cookies: [HTTPCookie]) {
        for c in cookies where !c.name.isEmpty {
            if c.value.isEmpty {
                jar.removeValue(forKey: c.name)
            } else {
                jar[c.name] = c.value
            }
        }
    }

    private func cookieHeader(_ jar: [String: String]) -> String {
        jar.map { "\($0.key)=\($0.value)" }.joined(separator: "; ")
    }

    private func parseDict(_ raw: String) -> [String: Any] {
        guard let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return [:]
        }
        return obj
    }

    private func parseArray(_ raw: String) -> [Any] {
        guard let data = raw.data(using: .utf8),
              let arr = try? JSONSerialization.jsonObject(with: data) as? [Any] else {
            return []
        }
        return arr
    }

    private func parseArrayFlexible(_ raw: String, keys: [String] = ["data"]) -> [Any] {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.isEmpty { return [] }
        if t.hasPrefix("[") { return parseArray(t) }
        if t.hasPrefix("{") {
            let obj = parseDict(t)
            for k in keys {
                if let arr = obj[k] as? [Any] { return arr }
            }
        }
        return []
    }

    private func stringify(_ obj: Any) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: obj),
              let str = String(data: data, encoding: .utf8) else {
            return "{}"
        }
        return str
    }

    private func parseLaravelError(_ raw: String) -> String {
        let obj = parseDict(raw)
        if let errs = obj["errors"] as? [String: Any] {
            var parts: [String] = []
            for v in errs.values {
                if let arr = v as? [Any] {
                    parts.append(contentsOf: arr.map { "\($0)" })
                } else {
                    parts.append("\(v)")
                }
            }
            if !parts.isEmpty { return parts.joined(separator: " ") }
        }
        if let msg = obj["message"] as? String, !msg.isEmpty { return msg }
        if let err = obj["error"] as? String, !err.isEmpty { return err }
        return "Неверный логин или пароль ETU ID."
    }

    // MARK: - LK Authenticated File Downloads

    private struct DownloadedData {
        let data: Data
        let contentType: String
        let filename: String
    }

    private func validateLkFileUrl(_ raw: String) -> String? {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty,
              s.rangeOfCharacter(from: CharacterSet.controlCharacters) == nil else {
            return nil
        }
        let candidate: String
        if s.hasPrefix("/") {
            if s.hasPrefix("//") { return nil }
            candidate = "\(lkBase)\(s)"
        } else {
            candidate = s
        }
        guard var comps = URLComponents(string: candidate),
              comps.scheme?.lowercased() == "https",
              comps.host?.lowercased() == "lk.etu.ru",
              comps.user == nil,
              comps.password == nil,
              comps.port == nil || comps.port == 443 else {
            return nil
        }
        comps.fragment = nil
        if comps.path.isEmpty { comps.path = "/" }
        return comps.url?.absoluteString
    }

    private func isValidCookieToken(_ raw: String) -> Bool {
        guard !raw.isEmpty, raw.count <= 4096 else { return false }
        return raw.range(of: #"^[A-Za-z0-9._~:/+%=-]+$"#, options: .regularExpression) != nil
    }

    private func isAllowedHttpsURL(_ rawURL: String, expectedHost: String) -> Bool {
        guard !rawURL.isEmpty,
              !rawURL.contains("\r"), !rawURL.contains("\n"), !rawURL.contains("\0"),
              let comps = URLComponents(string: rawURL) else { return false }
        return comps.scheme?.lowercased() == "https"
            && comps.host?.lowercased() == expectedHost.lowercased()
            && (comps.port == nil || comps.port == 443)
            && comps.user == nil
            && comps.password == nil
    }

    private func sha256Hex(_ value: String) -> String {
        let digest = SHA256.hash(data: Data(value.utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    private func parseVersionParts(_ raw: String) -> [Int] {
        guard let re = try? NSRegularExpression(pattern: #"\d+"#) else { return [] }
        let ns = raw as NSString
        return re.matches(in: raw, range: NSRange(location: 0, length: ns.length))
            .prefix(4)
            .compactMap { Int(ns.substring(with: $0.range)) }
    }

    private func isNewerVersion(_ latest: String, than current: String) -> Bool {
        let lt = parseVersionParts(latest)
        let ct = parseVersionParts(current)
        guard !lt.isEmpty, !ct.isEmpty else { return false }
        let maxLen = max(lt.count, ct.count)
        for i in 0..<maxLen {
            let l = i < lt.count ? lt[i] : 0
            let c = i < ct.count ? ct[i] : 0
            if l != c { return l > c }
        }
        return false
    }

    private func checkAppUpdate(force: Bool) async -> String {
        if !force, let cached = updateCache, Date().timeIntervalSince(cached.ts) < updateTTL {
            return cached.body
        }
        let current = ((Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "")
            .trimmingCharacters(in: CharacterSet(charactersIn: "vV \t\r\n"))
        var latest = ""
        var releaseURL = "\(releasesBaseURL)/latest"
        if let res = try? await performHTTP(
            session: noRedirectSession,
            method: "HEAD",
            urlString: releasesLatestURL,
            headers: ["User-Agent": "EtuPulse-iOS/1.0"]
        ), let loc = res.location,
           let range = loc.range(of: #"/releases/tag/(v?\d+\.\d+\.\d+(?:[-+.\w]*)?)"#, options: .regularExpression) {
            let matched = String(loc[range]).replacingOccurrences(of: "/releases/tag/", with: "")
            latest = matched.trimmingCharacters(in: CharacterSet(charactersIn: "vV"))
            releaseURL = "\(releasesBaseURL)/tag/\(matched)"
        }
        let hasUpdate = !latest.isEmpty && !current.isEmpty && isNewerVersion(latest, than: current)
        let tagPart = latest.isEmpty ? "" : "v\(latest)"
        let payload: [String: Any] = [
            "currentVersion": current,
            "latestVersion": latest.isEmpty ? current : latest,
            "hasUpdate": hasUpdate,
            "releaseUrl": releaseURL,
            "apkUrl": tagPart.isEmpty ? "" : "\(releasesBaseURL)/download/\(tagPart)/EtuPulse.apk",
            "ipaUrl": tagPart.isEmpty ? "" : "\(releasesBaseURL)/download/\(tagPart)/EtuPulse.ipa",
            "checkedAt": ISO8601DateFormatter().string(from: Date())
        ]
        let body = stringify(payload)
        if !latest.isEmpty {
            updateCache = (Date(), body)
        }
        return body
    }

    private func sanitizeFilename(_ name: String, fallback: String = "file") -> String {
        let base = (name as NSString).lastPathComponent
        let invalid = CharacterSet(charactersIn: "\\/:*?\"<>|\r\n\t")
        let cleaned = base.components(separatedBy: invalid).joined(separator: "_")
            .trimmingCharacters(in: CharacterSet(charactersIn: " ."))
        return cleaned.isEmpty ? fallback : cleaned
    }

    private func parseCdFilename(_ headerVal: String?) -> String? {
        guard let h = headerVal, !h.isEmpty else { return nil }
        if let r = h.range(of: #"filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;\s]+)"#, options: .regularExpression) {
            let sub = String(h[r])
            if let eq = sub.range(of: "''") {
                let raw = String(sub[eq.upperBound...]).trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
                return raw.removingPercentEncoding ?? raw
            }
        }
        if let r = h.range(of: #"filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)"#, options: .regularExpression) {
            let sub = String(h[r])
            if let eq = sub.firstIndex(of: "=") {
                return String(sub[sub.index(after: eq)...]).trimmingCharacters(in: CharacterSet(charactersIn: " \"'"))
            }
        }
        return nil
    }

    private func tryRefreshLkSession(_ lkSess: String) async -> (Bool, String) {
        guard let url = URL(string: "\(lkBase)/api/profile/current") else { return (false, lkSess) }
        var req = URLRequest(url: url, timeoutInterval: 15)
        req.httpMethod = "GET"
        req.httpShouldHandleCookies = false
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("XMLHttpRequest", forHTTPHeaderField: "X-Requested-With")
        req.setValue("lk_etu_ru_session=\(lkSess)", forHTTPHeaderField: "Cookie")
        guard let (_, response) = try? await manualSession.data(for: req),
              let http = response as? HTTPURLResponse,
              (200..<300).contains(http.statusCode) else {
            return (false, lkSess)
        }
        var strHeaders: [String: String] = [:]
        for (k, v) in http.allHeaderFields { strHeaders["\(k)"] = "\(v)" }
        let cookies = HTTPCookie.cookies(withResponseHeaderFields: strHeaders, for: url)
        if let nc = cookieValue(from: cookies, name: "lk_etu_ru_session"), !nc.isEmpty {
            lkCookie = nc
            return (true, nc)
        }
        return (true, lkSess)
    }

    private func lkDownloadData(urlString: String, lkCookie startCookie: String, maxBytes: Int = 12 * 1024 * 1024) async throws -> DownloadedData {
        func runOnce(sess: String) async throws -> DownloadedData? {
            var curURL = urlString
            var currentSess = sess
            for _ in 0..<6 {
                guard let url = URL(string: curURL) else {
                    throw BackendError.badRequest("Некорректный URL файла")
                }
                let isLk = url.scheme?.lowercased() == "https" && url.host?.lowercased() == "lk.etu.ru"
                var req = URLRequest(url: url, timeoutInterval: 30)
                req.httpMethod = "GET"
                req.httpShouldHandleCookies = false
                req.setValue("*/*", forHTTPHeaderField: "Accept")
                if isLk {
                    req.setValue("lk_etu_ru_session=\(currentSess)", forHTTPHeaderField: "Cookie")
                    req.setValue("\(lkBase)/student", forHTTPHeaderField: "Referer")
                }
                let (data, response) = try await noRedirectSession.data(for: req)
                let http = response as? HTTPURLResponse
                let status = http?.statusCode ?? 0
                var strHeaders: [String: String] = [:]
                if let http {
                    for (k, v) in http.allHeaderFields { strHeaders["\(k)"] = "\(v)" }
                }
                if isLk {
                    let cookies = HTTPCookie.cookies(withResponseHeaderFields: strHeaders, for: url)
                    if let nc = cookieValue(from: cookies, name: "lk_etu_ru_session"), !nc.isEmpty {
                        currentSess = nc
                        self.lkCookie = nc
                    }
                }
                if (300..<400).contains(status), let loc = http?.value(forHTTPHeaderField: "Location"),
                   let nextURL = URL(string: loc, relativeTo: url)?.absoluteURL {
                    let nhost = nextURL.host?.lowercased() ?? ""
                    let npath = nextURL.path
                    if nhost == "id.etu.ru" || npath.contains("/etuid/auth") || npath.trimmingCharacters(in: CharacterSet(charactersIn: "/")) == "login" {
                        return nil
                    }
                    guard nextURL.scheme?.lowercased() == "https", nextURL.user == nil, nextURL.password == nil else {
                        throw BackendError.upstream("Небезопасное перенаправление при загрузке файла.")
                    }
                    curURL = nextURL.absoluteString
                    continue
                }
                if status == 401 || status == 403 || status == 419 {
                    return nil
                }
                guard (200..<300).contains(status) else {
                    throw BackendError.upstream("LK File HTTP \(status)")
                }
                if data.count > maxBytes {
                    throw BackendError.upstream("Файл слишком большой для предпросмотра/загрузки.")
                }
                var ctype = (http?.value(forHTTPHeaderField: "Content-Type") ?? "")
                    .split(separator: ";", maxSplits: 1)
                    .first
                    .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) } ?? "application/octet-stream"
                if ctype.isEmpty { ctype = "application/octet-stream" }
                if ctype.lowercased().contains("text/html") && isLk {
                    let head = String(data: data.prefix(512), encoding: .utf8)?.lowercased() ?? ""
                    if head.contains("id.etu.ru") || head.contains("/etuid/auth") {
                        return nil
                    }
                }
                let cdName = parseCdFilename(http?.value(forHTTPHeaderField: "Content-Disposition"))
                let urlName = url.lastPathComponent.removingPercentEncoding ?? url.lastPathComponent
                let fname = sanitizeFilename(cdName ?? urlName, fallback: "file")
                if ctype == "application/octet-stream" {
                    let ext = (fname as NSString).pathExtension.lowercased()
                    if !ext.isEmpty, let mime = UTType(filenameExtension: ext)?.preferredMIMEType {
                        ctype = mime
                    }
                }
                return DownloadedData(data: data, contentType: ctype, filename: fname)
            }
            throw BackendError.upstream("Слишком много перенаправлений при загрузке файла.")
        }

        if let first = try await runOnce(sess: startCookie) {
            return first
        }
        let (ok, renewed) = await tryRefreshLkSession(startCookie)
        guard ok, let second = try await runOnce(sess: renewed) else {
            throw BackendError.unauthorized("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        }
        return second
    }

    @MainActor
    private static func presentShareSheet(for url: URL) {
        let vc = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        guard let scene = UIApplication.shared.connectedScenes
            .compactMap({ $0 as? UIWindowScene })
            .first(where: { $0.activationState == .foregroundActive })
            ?? UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
              let root = scene.windows.first(where: { $0.isKeyWindow })?.rootViewController ?? scene.windows.first?.rootViewController else {
            return
        }
        var top = root
        while let presented = top.presentedViewController {
            top = presented
        }
        if let pop = vc.popoverPresentationController {
            pop.sourceView = top.view
            pop.sourceRect = CGRect(x: top.view.bounds.midX, y: top.view.bounds.midY, width: 0, height: 0)
            pop.permittedArrowDirections = []
        }
        top.present(vc, animated: true)
    }

    private func errJSON(_ msg: String) -> String {
        stringify(["error": msg])
    }

    private func moscowCalendar() -> Calendar {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "Europe/Moscow") ?? .current
        return cal
    }

    private func parseYMD(_ raw: String) -> Date? {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "Europe/Moscow") ?? .current
        f.dateFormat = "yyyy-MM-dd"
        return f.date(from: raw)
    }

    private func formatYMD(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "Europe/Moscow") ?? .current
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    private enum BackendError: Error {
        case unauthorized(String)
        case badRequest(String)
        case upstream(String)
    }
}
