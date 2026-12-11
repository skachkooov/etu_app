import Foundation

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

    private let attCookieKey = "etu_att_session"
    private let lkCookieKey = "etu_lk_session"

    private var publicCache: [String: (ts: Date, body: String)] = [:]
    private var groupStatsCache: [String: (ts: Date, body: String)] = [:]
    private let publicTTL: TimeInterval = 300
    private let groupStatsTTL: TimeInterval = 60

    private let noRedirectDelegate = NoRedirectDelegate()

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
                return (200, #"{"ok":true}"#)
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
                gradesObj = parseDict(try await lkRequest(path: "/api/education/\(eduId)/grades", lkCookie: lk))
            }
            return (200, stringify([
                "educations": educations,
                "educationId": eduId as Any,
                "grades": gradesObj["grades"] ?? [],
                "regradeTickets": gradesObj["regrade_tickets"] ?? []
            ]))
        }

        if path == "/api/lk/hostel" {
            var contracts = parseArray(try await lkRequest(path: "/api/hostel-accommodation-contracts", lkCookie: lk))
            if contracts.isEmpty {
                if let altRaw = try? await lkRequest(path: "/api/hostel-contracts", lkCookie: lk) {
                    let alt = parseArray(altRaw)
                    if !alt.isEmpty { contracts = alt }
                }
            }
            var enriched: [[String: Any]] = []
            for item in contracts {
                guard var dict = item as? [String: Any] else { continue }
                var ops: Any = [:]
                if let cid = dict["id"] {
                    if let opsRaw = try? await lkRequest(path: "/api/hostel-accommodation-contracts/\(cid)/operations", lkCookie: lk) {
                        ops = parseDict(opsRaw)
                    }
                }
                dict["operations"] = ops
                enriched.append(dict)
            }
            return (200, stringify(["contracts": enriched]))
        }

        if path == "/api/lk/scholarships" {
            let paygrounds = parseArray(try await lkRequest(path: "/api/scholarships", lkCookie: lk))
            var items: [[String: Any]] = []
            for pgAny in paygrounds.prefix(5) {
                guard var pg = pgAny as? [String: Any] else { continue }
                var pays: [Any] = []
                if let pid = pg["id"] {
                    if let paysRaw = try? await lkRequest(path: "/api/scholarships/\(pid)/pays", lkCookie: lk) {
                        pays = parseArray(paysRaw)
                    }
                }
                pg["pays"] = pays
                items.append(pg)
            }
            return (200, stringify(["scholarships": items]))
        }

        return (404, errJSON("Неизвестный маршрут LK"))
    }

    // MARK: - Hint Enrichment

    private func enrichLeaderStudents(cookie: String, lessonId: String, groupId: String?) async throws -> String {
        let encId = lessonId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? lessonId
        let baseRaw = try await attendanceRequest(method: "GET", path: "/schedule/check-in/leader/\(encId)", cookie: cookie)
        var baseObj = parseDict(baseRaw)
        var users = baseObj["users"] as? [[String: Any]] ?? []
        var hints: [Int: (teacher: Bool, access: Bool?)] = [:]

        if let groupId, !groupId.isEmpty {
            let cacheKey = "\(cookie.hashValue):\(groupId)"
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
        let noRedirConfig = URLSessionConfiguration.ephemeral
        noRedirConfig.httpShouldSetCookies = false
        let noRedirSession = URLSession(configuration: noRedirConfig, delegate: noRedirectDelegate, delegateQueue: nil)

        // 1. Start OAuth on digital.etu.ru
        let startRes = try await performHTTP(
            session: noRedirSession,
            method: "GET",
            urlString: "\(attendanceBase)/auth/etuid"
        )
        guard let authorizeLocation = startRes.location,
              let initCookie = extractCookieValue(headers: startRes.setCookies, name: "connect.digital-attendance") else {
            throw BackendError.upstream("Не удалось начать авторизацию через ETU ID.")
        }
        var attSession = initCookie
        let oauthQuery = URLComponents(string: authorizeLocation)?.percentEncodedQuery ?? ""

        // 2. Initialize CSRF + session on api.id.etu.ru
        let idStorage = HTTPCookieStorage()
        let idConfig = URLSessionConfiguration.ephemeral
        idConfig.httpCookieStorage = idStorage
        idConfig.httpShouldSetCookies = true
        let idSession = URLSession(configuration: idConfig)

        let idHeaders = [
            "Accept": "application/json",
            "Origin": "https://id.etu.ru",
            "Referer": "https://id.etu.ru/",
            "X-App-Locale": "ru"
        ]

        let initRes = try await performHTTP(session: idSession, method: "GET", urlString: "\(idBase)/initialize", headers: idHeaders)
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
            session: idSession,
            method: "POST",
            urlString: "\(idBase)/auth/login",
            headers: idHeaders.merging(["Content-Type": "application/json"]) { _, new in new },
            body: loginPayload
        )
        if !(200..<300).contains(loginRes.status) {
            throw BackendError.unauthorized(parseLaravelError(loginRes.body))
        }

        // Refresh CSRF token
        if let refRes = try? await performHTTP(session: idSession, method: "GET", urlString: "\(idBase)/initialize", headers: idHeaders),
           let newTok = parseDict(refRes.body)["token"] as? String, !newTok.isEmpty {
            csrfToken = newTok
        }

        // 4. OAuth authorize on api.id.etu.ru/portal
        guard let cbUrl = try await resolveOAuthCallback(
            oauthQuery: oauthQuery,
            idSession: idSession,
            idHeaders: idHeaders,
            csrfToken: csrfToken
        ) else {
            throw BackendError.upstream("ETU ID не вернул ссылку перенаправления.")
        }

        // 5. Deliver code to digital.etu.ru
        var curURL = cbUrl
        for _ in 0..<5 {
            let cbRes = try await performHTTP(
                session: noRedirSession,
                method: "GET",
                urlString: curURL,
                headers: [
                    "Cookie": "connect.digital-attendance=\(attSession)",
                    "Accept": "text/html,application/json"
                ]
            )
            if let nc = extractCookieValue(headers: cbRes.setCookies, name: "connect.digital-attendance") {
                attSession = nc
            }
            if (300..<400).contains(cbRes.status), let loc = cbRes.location,
               let base = URL(string: curURL), let next = URL(string: loc, relativeTo: base)?.absoluteURL,
               next.host == "digital.etu.ru" {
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
        let lkSess = try? await lkEtuIdSso(idSession: idSession, idHeaders: idHeaders, csrfToken: csrfToken)
        return (attSession, lkSess, userObj)
    }

    private func resolveOAuthCallback(
        oauthQuery: String,
        idSession: URLSession,
        idHeaders: [String: String],
        csrfToken: String
    ) async throws -> String? {
        let getRes = try await performHTTP(
            session: idSession,
            method: "GET",
            urlString: "\(idPortalBase)/oauth/authorize?\(oauthQuery)",
            headers: idHeaders
        )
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
            session: idSession,
            method: "POST",
            urlString: "\(idPortalBase)/oauth/authorize",
            headers: idHeaders.merging(["Content-Type": "application/json"]) { _, new in new },
            body: approvePayload
        )
        return parseDict(postRes.body)["redirect"] as? String
    }

    private func lkEtuIdSso(
        idSession: URLSession,
        idHeaders: [String: String],
        csrfToken: String
    ) async throws -> String? {
        let lkStorage = HTTPCookieStorage()
        let lkConfig = URLSessionConfiguration.ephemeral
        lkConfig.httpCookieStorage = lkStorage
        lkConfig.httpShouldSetCookies = true
        let lkNoRedir = URLSession(configuration: lkConfig, delegate: noRedirectDelegate, delegateQueue: nil)

        let initRes = try await performHTTP(
            session: lkNoRedir,
            method: "GET",
            urlString: "\(lkBase)/etuid/auth/initialize?force=1"
        )
        guard let authLoc = initRes.location else { return nil }
        let lkQuery = URLComponents(string: authLoc)?.percentEncodedQuery ?? ""
        guard let cbUrl = try await resolveOAuthCallback(
            oauthQuery: lkQuery,
            idSession: idSession,
            idHeaders: idHeaders,
            csrfToken: csrfToken
        ) else { return nil }

        var curURL = cbUrl
        for _ in 0..<6 {
            let res = try await performHTTP(
                session: lkNoRedir,
                method: "GET",
                urlString: curURL,
                headers: ["Accept": "text/html,application/json"]
            )
            if (300..<400).contains(res.status), let loc = res.location,
               let base = URL(string: curURL), let next = URL(string: loc, relativeTo: base)?.absoluteURL,
               next.host == "lk.etu.ru" {
                curURL = next.absoluteString
                continue
            }
            break
        }

        let lkSess = lkStorage.cookies?.last(where: { $0.name == "lk_etu_ru_session" && !$0.value.isEmpty })?.value
        guard let lkSess else { return nil }
        _ = try await lkRequest(path: "/api/profile/current", lkCookie: lkSess)
        return lkSess
    }

    // MARK: - HTTP Helpers

    private func cachedPublicGet(key: String, url: String) async throws -> String {
        if let entry = publicCache[key], Date().timeIntervalSince(entry.ts) < publicTTL {
            return entry.body
        }
        let res = try await performHTTP(
            session: .shared,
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
            session: .shared,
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
            session: .shared,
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
            session: .shared,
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
        let xsrfRaw = extractCookieValue(headers: preRes.setCookies, name: "XSRF-TOKEN")
        var cookieStr = "lk_etu_ru_session=\(lkCookie)"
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
            session: .shared,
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
            session: .shared,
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
        let setCookies: [String]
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
        var setCookies: [String] = []
        if let http {
            for (k, v) in http.allHeaderFields {
                if "\(k)".lowercased() == "set-cookie" {
                    setCookies.append("\(v)")
                }
            }
        }
        return HTTPResult(status: status, body: text, location: loc, setCookies: setCookies)
    }

    // MARK: - Utilities

    private func queryParam(_ comps: URLComponents?, _ name: String) -> String? {
        comps?.queryItems?.first(where: { $0.name == name })?.value
    }

    private func extractCookieValue(headers: [String], name: String) -> String? {
        let pattern = "(?:^|;\\s*|,)\\s*\(NSRegularExpression.escapedPattern(for: name))=([^;]+)"
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
        for hdr in headers {
            let range = NSRange(hdr.startIndex..<hdr.endIndex, in: hdr)
            if let match = regex.firstMatch(in: hdr, range: range),
               let r = Range(match.range(at: 1), in: hdr) {
                return String(hdr[r])
            }
        }
        return nil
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
