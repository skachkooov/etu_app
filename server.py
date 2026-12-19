import datetime
import hashlib
import html as html_lib
import http.cookiejar
import json
import mimetypes
import os
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
PORT = int(os.environ.get("PORT", "8787"))

MOBILE_BASE = "https://digital.etu.ru/api/mobile"
DIGITAL_GENERAL_BASE = "https://digital.etu.ru/api/general"
ATTENDANCE_BASE = "https://digital.etu.ru/attendance/api"
ID_BASE = "https://api.id.etu.ru"
ID_PORTAL_BASE = "https://api.id.etu.ru/portal"
LK_BASE = "https://lk.etu.ru"

PUBLIC_CACHE = {}
GROUP_STATS_CACHE = {}
CANTEEN_CACHE = None
APP_UPDATE_CACHE = None
CACHE_TTL_SECONDS = 300
GROUP_STATS_TTL_SECONDS = 60
CANTEEN_TTL_SECONDS = 1800
APP_UPDATE_TTL_SECONDS = 21600
MAX_JSON_BODY_BYTES = 2 * 1024 * 1024
CANTEEN_MAIN_URL = "http://latte.tvstend.ru/reklama"
CANTEEN_DRINKS_URL = "http://latte.tvstend.ru/china4"
GITHUB_RELEASES_LATEST_URL = "https://github.com/skachkooov/etu_app/releases/latest"
GITHUB_RELEASES_BASE_URL = "https://github.com/skachkooov/etu_app/releases"
SAFE_INLINE_IMAGE_TYPES = {
    "image/jpeg",
    "image/png",
    "image/gif",
    "image/webp",
    "image/bmp",
    "image/avif",
}
COOKIE_TOKEN_RE = re.compile(r"^[A-Za-z0-9._~:/+%=-]+$")


def is_valid_cookie_token(raw):
    return bool(raw) and len(raw) <= 4096 and bool(COOKIE_TOKEN_RE.fullmatch(raw))


def is_allowed_https_url(raw_url, expected_host):
    if not raw_url or any(ch in str(raw_url) for ch in ("\r", "\n", "\x00")):
        return False
    try:
        p = urllib.parse.urlparse(str(raw_url))
    except Exception:
        return False
    return (
        p.scheme.lower() == "https"
        and (p.hostname or "").lower() == expected_host.lower()
        and p.port in (None, 443)
        and not p.username
        and not p.password
    )


def parse_version_tuple(raw):
    nums = re.findall(r"\d+", str(raw or ""))
    if not nums:
        return ()
    return tuple(int(x) for x in nums[:4])


def is_newer_version(latest, current):
    lt = parse_version_tuple(latest)
    ct = parse_version_tuple(current)
    if not lt or not ct:
        return False
    width = max(len(lt), len(ct))
    lt_pad = lt + (0,) * (width - len(lt))
    ct_pad = ct + (0,) * (width - len(ct))
    return lt_pad > ct_pad


def get_local_app_version():
    try:
        return (BASE_DIR / "VERSION").read_text(encoding="utf-8").strip().lstrip("vV")
    except Exception:
        return ""


def check_app_update(force=False):
    global APP_UPDATE_CACHE
    now = time.time()
    current = get_local_app_version()
    if not force and APP_UPDATE_CACHE and (now - APP_UPDATE_CACHE[0]) < APP_UPDATE_TTL_SECONDS:
        return APP_UPDATE_CACHE[1]

    latest = None
    release_url = f"{GITHUB_RELEASES_BASE_URL}/latest"
    no_redir = urllib.request.build_opener(NoRedirectHandler())
    req = urllib.request.Request(
        GITHUB_RELEASES_LATEST_URL,
        method="HEAD",
        headers={"User-Agent": "EtuPulse/1.0"},
    )
    try:
        with no_redir.open(req, timeout=10) as resp:
            loc = resp.headers.get("Location") or resp.geturl()
    except urllib.error.HTTPError as e:
        loc = e.headers.get("Location") if e.code in (301, 302, 303, 307, 308) else None
    except Exception:
        loc = None

    if loc:
        m = re.search(r"/releases/tag/(v?\d+\.\d+\.\d+(?:[-+.\w]*)?)", loc)
        if m:
            tag = m.group(1)
            latest = tag.lstrip("vV")
            release_url = f"{GITHUB_RELEASES_BASE_URL}/tag/{tag}"

    has_update = bool(latest and current and is_newer_version(latest, current))
    tag_part = f"v{latest}" if latest else ""
    payload = {
        "currentVersion": current,
        "latestVersion": latest or current,
        "hasUpdate": has_update,
        "releaseUrl": release_url,
        "apkUrl": f"{GITHUB_RELEASES_BASE_URL}/download/{tag_part}/EtuPulse.apk" if tag_part else "",
        "ipaUrl": f"{GITHUB_RELEASES_BASE_URL}/download/{tag_part}/EtuPulse.ipa" if tag_part else "",
        "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }
    if latest:
        APP_UPDATE_CACHE = (now, payload)
    return payload


class NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def get_lan_ips():
    ips = []
    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            ip = info[4][0]
            if not ip.startswith("127.") and not ip.startswith("169.254.") and ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip not in ips:
            ips.insert(0, ip)
    except Exception:
        pass
    return ips


def cached_get_json(cache_key, url):
    now = time.time()
    entry = PUBLIC_CACHE.get(cache_key)
    if entry and (now - entry[0]) < CACHE_TTL_SECONDS:
        return entry[1]
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    PUBLIC_CACHE[cache_key] = (now, data)
    return data


def extract_cookie_value(set_cookie_headers, name):
    for header in set_cookie_headers or []:
        c = SimpleCookie()
        try:
            c.load(header)
            if name in c:
                return c[name].value
        except Exception:
            pass
        m = re.search(rf"(?:^|;\s*){re.escape(name)}=([^;]+)", header)
        if m:
            return m.group(1)
    return None


def etu_id_login(email, password):
    """Performs the official ETU ID OAuth2/PKCE flow on behalf of the user's browser session."""
    no_redir_opener = urllib.request.build_opener(NoRedirectHandler())

    # 1. Start OAuth flow on digital.etu.ru to get connect.digital-attendance cookie & id.etu.ru redirect
    att_cookie = None
    authorize_location = None
    try:
        resp = no_redir_opener.open(f"{ATTENDANCE_BASE}/auth/etuid", timeout=15)
        authorize_location = resp.headers.get("Location")
        att_cookie = extract_cookie_value(resp.headers.get_all("Set-Cookie"), "connect.digital-attendance")
    except urllib.error.HTTPError as e:
        if e.code in (301, 302, 303, 307, 308):
            authorize_location = e.headers.get("Location")
            att_cookie = extract_cookie_value(e.headers.get_all("Set-Cookie"), "connect.digital-attendance")
        else:
            raise RuntimeError(f"Ошибка инициализации входа ({e.code})")

    if not authorize_location or not att_cookie:
        raise RuntimeError("Не удалось начать авторизацию через ETU ID.")

    parsed_auth = urllib.parse.urlparse(authorize_location)
    oauth_query = parsed_auth.query

    # 2. Initialize CSRF token and session on api.id.etu.ru
    cj = http.cookiejar.CookieJar()
    id_opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    id_headers = {
        "Accept": "application/json",
        "Origin": "https://id.etu.ru",
        "Referer": "https://id.etu.ru/",
        "X-App-Locale": "ru",
    }

    init_req = urllib.request.Request(f"{ID_BASE}/initialize", headers=id_headers)
    with id_opener.open(init_req, timeout=15) as r:
        init_data = json.loads(r.read().decode("utf-8"))
    csrf_token = init_data.get("token")
    if not csrf_token:
        raise RuntimeError("Не удалось получить CSRF-токен ETU ID.")

    # 3. Submit email & password to api.id.etu.ru/auth/login
    login_body = json.dumps({
        "email": email,
        "password": password,
        "remember": True,
        "_token": csrf_token,
    }).encode("utf-8")
    login_req = urllib.request.Request(
        f"{ID_BASE}/auth/login",
        data=login_body,
        method="POST",
        headers={**id_headers, "Content-Type": "application/json"},
    )
    try:
        with id_opener.open(login_req, timeout=15) as r:
            login_resp = json.loads(r.read().decode("utf-8"))
            print("[auth] step 3 login ok", flush=True)
    except urllib.error.HTTPError as e:
        raw_err = e.read().decode("utf-8", errors="ignore")
        print(f"[auth] step 3 login err {e.code}", flush=True)
        msg = "Неверный логин или пароль ETU ID."
        try:
            err_json = json.loads(raw_err)
            errors = err_json.get("errors")
            if isinstance(errors, dict):
                parts = []
                for v in errors.values():
                    if isinstance(v, list):
                        parts.extend(str(x) for x in v)
                    else:
                        parts.append(str(v))
                if parts:
                    msg = " ".join(parts)
            elif err_json.get("message"):
                msg = str(err_json["message"])
            elif err_json.get("error"):
                msg = str(err_json["error"])
        except Exception:
            pass
        raise PermissionError(msg)

    # Refresh CSRF token after login session regeneration
    try:
        refresh_req = urllib.request.Request(f"{ID_BASE}/initialize", headers=id_headers)
        with id_opener.open(refresh_req, timeout=15) as r:
            refreshed = json.loads(r.read().decode("utf-8"))
            if refreshed.get("token"):
                csrf_token = refreshed["token"]
    except Exception:
        pass

    # 4. Complete OAuth authorize step on api.id.etu.ru/portal
    oauth_get_req = urllib.request.Request(
        f"{ID_PORTAL_BASE}/oauth/authorize?{oauth_query}",
        headers=id_headers,
    )
    try:
        with id_opener.open(oauth_get_req, timeout=15) as r:
            oauth_data = json.loads(r.read().decode("utf-8"))
            print(f"[auth] step 4 GET oauth status={oauth_data.get('status')}", flush=True)
    except urllib.error.HTTPError as e:
        raw_err = e.read().decode("utf-8", errors="ignore")
        print(f"[auth] step 4 GET oauth err {e.code}", flush=True)
        raise RuntimeError(f"Ошибка OAuth ETU ID ({e.code}): {raw_err[:200]}")

    callback_url = None
    if oauth_data.get("status") == "redirect":
        callback_url = oauth_data.get("redirect")
    else:
        inner = oauth_data.get("data") or {}
        state = inner.get("state")
        client_id = (inner.get("client") or {}).get("id")
        auth_token = inner.get("auth_token")
        if not (state and client_id and auth_token):
            raise RuntimeError("ETU ID запросил дополнительное подтверждение. Попробуйте войти через cookie.")
        approve_body = json.dumps({
            "state": state,
            "client_id": client_id,
            "auth_token": auth_token,
            "_token": csrf_token,
        }).encode("utf-8")
        approve_req = urllib.request.Request(
            f"{ID_PORTAL_BASE}/oauth/authorize",
            data=approve_body,
            method="POST",
            headers={**id_headers, "Content-Type": "application/json"},
        )
        with id_opener.open(approve_req, timeout=15) as r:
            approve_data = json.loads(r.read().decode("utf-8"))
            print(f"[auth] step 4 POST oauth status={approve_data.get('status')}", flush=True)
        callback_url = approve_data.get("redirect")

    if not callback_url:
        raise RuntimeError("ETU ID не вернул ссылку перенаправления.")

    # 5. Deliver authorization code to digital.etu.ru callback with the session cookie
    if not is_allowed_https_url(callback_url, "digital.etu.ru"):
        raise RuntimeError("ETU ID вернул недопустимый адрес перенаправления.")
    current_url = callback_url
    for _ in range(5):
        if not is_allowed_https_url(current_url, "digital.etu.ru"):
            break
        cb_req = urllib.request.Request(
            current_url,
            headers={
                "Cookie": f"connect.digital-attendance={att_cookie}",
                "Accept": "text/html,application/json",
            },
        )
        try:
            with no_redir_opener.open(cb_req, timeout=15) as r:
                new_cookie = extract_cookie_value(r.headers.get_all("Set-Cookie"), "connect.digital-attendance")
                if new_cookie:
                    att_cookie = new_cookie
                break
        except urllib.error.HTTPError as e:
            new_cookie = extract_cookie_value(e.headers.get_all("Set-Cookie"), "connect.digital-attendance")
            if new_cookie:
                att_cookie = new_cookie
            if e.code in (301, 302, 303, 307, 308):
                loc = e.headers.get("Location")
                if not loc:
                    break
                next_url = urllib.parse.urljoin(current_url, loc)
                if is_allowed_https_url(next_url, "digital.etu.ru"):
                    current_url = next_url
                    continue
                break
            raise RuntimeError(f"Ошибка завершения входа на digital.etu.ru ({e.code})")

    # 6. Verify authenticated session on current-user
    user_data = attendance_request("GET", "/auth/current-user", cookie=att_cookie)
    if not isinstance(user_data, dict) or not user_data.get("user"):
        raise RuntimeError("Сессия не подтверждена сервером ЛЭТИ.")

    # 7. Non-fatal SSO into lk.etu.ru using the already authenticated id_opener
    lk_cookie = lk_etu_id_sso(id_opener, id_headers, csrf_token)
    return att_cookie, lk_cookie, user_data["user"]


def lk_etu_id_sso(id_opener, id_headers, csrf_token):
    """Uses the active api.id.etu.ru session to obtain an lk_etu_ru_session cookie."""
    try:
        lk_cj = http.cookiejar.CookieJar()
        lk_no_redir = urllib.request.build_opener(
            urllib.request.HTTPCookieProcessor(lk_cj), NoRedirectHandler()
        )
        init_url = f"{LK_BASE}/etuid/auth/initialize?force=1"
        authorize_loc = None
        try:
            r = lk_no_redir.open(init_url, timeout=15)
            authorize_loc = r.headers.get("Location")
        except urllib.error.HTTPError as e:
            if e.code in (301, 302, 303, 307, 308):
                authorize_loc = e.headers.get("Location")
            else:
                return None

        if not authorize_loc:
            return None

        lk_query = urllib.parse.urlparse(authorize_loc).query
        oauth_req = urllib.request.Request(
            f"{ID_PORTAL_BASE}/oauth/authorize?{lk_query}", headers=id_headers
        )
        with id_opener.open(oauth_req, timeout=15) as r:
            oauth_data = json.loads(r.read().decode("utf-8"))

        cb_url = None
        if oauth_data.get("status") == "redirect":
            cb_url = oauth_data.get("redirect")
        else:
            inner = oauth_data.get("data") or {}
            st = inner.get("state")
            cid = (inner.get("client") or {}).get("id")
            atok = inner.get("auth_token")
            if st and cid and atok:
                app_body = json.dumps({
                    "state": st,
                    "client_id": cid,
                    "auth_token": atok,
                    "_token": csrf_token,
                }).encode("utf-8")
                app_req = urllib.request.Request(
                    f"{ID_PORTAL_BASE}/oauth/authorize",
                    data=app_body,
                    method="POST",
                    headers={**id_headers, "Content-Type": "application/json"},
                )
                with id_opener.open(app_req, timeout=15) as r:
                    cb_url = json.loads(r.read().decode("utf-8")).get("redirect")

        if not cb_url or not is_allowed_https_url(cb_url, "lk.etu.ru"):
            return None

        cur_url = cb_url
        for _ in range(6):
            if not is_allowed_https_url(cur_url, "lk.etu.ru"):
                break
            req = urllib.request.Request(cur_url, headers={"Accept": "text/html,application/json"})
            try:
                with lk_no_redir.open(req, timeout=15) as r:
                    break
            except urllib.error.HTTPError as e:
                if e.code in (301, 302, 303, 307, 308):
                    loc = e.headers.get("Location")
                    if not loc:
                        break
                    nxt = urllib.parse.urljoin(cur_url, loc)
                    if is_allowed_https_url(nxt, "lk.etu.ru"):
                        cur_url = nxt
                        continue
                break

        lk_sess = None
        for c in lk_cj:
            if c.name == "lk_etu_ru_session" and c.value:
                lk_sess = c.value
        if lk_sess:
            # Quick verification call
            lk_request("GET", "/api/profile/current", lk_cookie=lk_sess)
            print("[auth] step 7 lk.etu.ru sso ok", flush=True)
            return lk_sess
    except Exception as ex:
        print(f"[auth] step 7 lk sso skipped: {ex}", flush=True)
    return None


def lk_request(method, path, lk_cookie, body=None, extra_headers=None):
    url = f"{LK_BASE}{path}"
    headers = {
        "Accept": "application/json",
        "X-Requested-With": "XMLHttpRequest",
        "Cookie": f"lk_etu_ru_session={lk_cookie}",
    }
    if extra_headers:
        headers.update(extra_headers)
    data_bytes = None
    if body is not None:
        data_bytes = json.dumps(body).encode("utf-8") if not isinstance(body, (bytes, str)) else (body.encode("utf-8") if isinstance(body, str) else body)
        headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data_bytes, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="ignore")
        if e.code in (401, 403):
            raise PermissionError("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        raise RuntimeError(f"LK HTTP {e.code}: {raw[:220]}")


def extract_first_url(obj):
    if isinstance(obj, str):
        t = obj.strip()
        return t if t.lower().startswith("http") else None
    if isinstance(obj, dict):
        for k in sorted(obj.keys()):
            found = extract_first_url(obj[k])
            if found:
                return found
    elif isinstance(obj, list):
        for item in obj:
            found = extract_first_url(item)
            if found:
                return found
    return None


def extract_list(obj, *keys):
    if isinstance(obj, list):
        return obj
    if isinstance(obj, dict):
        for k in keys:
            val = obj.get(k)
            if isinstance(val, list):
                return val
    return []


def parse_hhmm_sec(val):
    m = re.match(r"^(\d{1,2}):(\d{2})$", str(val or "").strip())
    if not m:
        return None
    return int(m.group(1)) * 3600 + int(m.group(2)) * 60


DAY_CODES = ["MON", "TUE", "WED", "THU", "FRI", "SAT"]


def build_free_rooms(day_idx, week_str):
    cache_key = f"freerooms:{day_idx}:{week_str}"
    now = time.time()
    entry = PUBLIC_CACHE.get(cache_key)
    if entry and (now - entry[0]) < CACHE_TTL_SECONDS:
        return entry[1]

    auds = cached_get_json("auditoriums", f"{DIGITAL_GENERAL_BASE}/dicts/auditoriums")
    day_code = DAY_CODES[day_idx]
    day_sched = cached_get_json(f"daysched:{day_code}", f"{MOBILE_BASE}/schedule?weekDay={day_code}")

    busy_map = {}
    seen_slots = {}
    day_key = str(day_idx)
    if isinstance(day_sched, dict):
        for gdata in day_sched.values():
            lessons = (((gdata or {}).get("days") or {}).get(day_key) or {}).get("lessons") or []
            for l in lessons:
                lw = str(l.get("week") or "").strip()
                if lw and lw != "0" and lw != week_str:
                    continue
                rm = str(l.get("room") or "").strip()
                if not rm:
                    continue
                s = str(l.get("start_time") or "").strip()
                e = str(l.get("end_time") or "").strip()
                ss = l.get("start_time_seconds")
                es = l.get("end_time_seconds")
                if not isinstance(ss, int):
                    ss = parse_hhmm_sec(s)
                if not isinstance(es, int):
                    es = parse_hhmm_sec(e)
                if ss is None or es is None:
                    continue
                slot_key = f"{s}|{e}"
                if rm not in seen_slots:
                    seen_slots[rm] = set()
                    busy_map[rm] = []
                if slot_key in seen_slots[rm]:
                    continue
                seen_slots[rm].add(slot_key)
                busy_map[rm].append({
                    "s": s,
                    "e": e,
                    "ss": ss,
                    "es": es,
                    "n": l.get("name") or "",
                    "t": l.get("subjectType") or "",
                })

    for rm in busy_map:
        busy_map[rm].sort(key=lambda x: x["ss"])

    rooms = []
    for a in (auds if isinstance(auds, list) else []):
        types = [str(t) for t in (a.get("auditoriumTypes") or [])]
        if "Fake" in types:
            continue
        disp = str(a.get("displayName") or a.get("number") or "").strip()
        num = str(a.get("number") or "").strip()
        if not disp:
            continue
        busy = busy_map.get(disp)
        if busy is None and num:
            busy = busy_map.get(num)
        rooms.append({
            "name": disp,
            "building": a.get("buildingId") or 0,
            "capacity": a.get("capacity"),
            "types": types,
            "comment": a.get("comment") or "",
            "dept": bool(a.get("departmentOwner")),
            "repair": bool(a.get("repair")),
            "reserve": bool(a.get("reserve")),
            "busy": busy or [],
        })

    rooms.sort(key=lambda r: (int(r["building"] or 0), r["name"]))
    result = {"day": day_idx, "week": week_str, "rooms": rooms}
    PUBLIC_CACHE[cache_key] = (now, result)
    return result


def lk_csrf_headers(lk_cookie):
    xsrf_raw = None
    pre_req = urllib.request.Request(
        f"{LK_BASE}/api/profile/menu_counters",
        method="GET",
        headers={
            "Accept": "application/json",
            "X-Requested-With": "XMLHttpRequest",
            "Cookie": f"lk_etu_ru_session={lk_cookie}",
        },
    )
    try:
        with urllib.request.urlopen(pre_req, timeout=15) as resp:
            xsrf_raw = extract_cookie_value(resp.headers.get_all("Set-Cookie"), "XSRF-TOKEN")
    except urllib.error.HTTPError as e:
        if e.code in (401, 403):
            raise PermissionError("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        xsrf_raw = extract_cookie_value(e.headers.get_all("Set-Cookie"), "XSRF-TOKEN")

    cookie_hdr = f"lk_etu_ru_session={lk_cookie}"
    headers = {
        "Origin": LK_BASE,
        "Referer": f"{LK_BASE}/student",
    }
    if xsrf_raw:
        cookie_hdr += f"; XSRF-TOKEN={xsrf_raw}"
        headers["X-XSRF-TOKEN"] = urllib.parse.unquote(xsrf_raw)
    headers["Cookie"] = cookie_hdr
    return headers


def lk_patch(path, lk_cookie):
    headers = lk_csrf_headers(lk_cookie)
    return lk_request("PATCH", path, lk_cookie=lk_cookie, extra_headers=headers)


def lk_post_form(path, lk_cookie, form_dict):
    headers = lk_csrf_headers(lk_cookie)
    headers["Content-Type"] = "application/x-www-form-urlencoded; charset=utf-8"
    encoded = urllib.parse.urlencode(form_dict).encode("utf-8")
    return lk_request("POST", path, lk_cookie=lk_cookie, body=encoded, extra_headers=headers)


def validate_lk_file_url(raw_url):
    s = str(raw_url or "").strip()
    if not s or any(ch in s for ch in ("\r", "\n", "\x00")):
        return None
    if s.startswith("/"):
        if s.startswith("//"):
            return None
        s = f"{LK_BASE}{s}"
    try:
        p = urllib.parse.urlparse(s)
    except Exception:
        return None
    if p.scheme.lower() != "https":
        return None
    if (p.hostname or "").lower() != "lk.etu.ru":
        return None
    if p.port not in (None, 443):
        return None
    if p.username or p.password:
        return None
    return urllib.parse.urlunparse(("https", "lk.etu.ru", p.path or "/", p.params, p.query, ""))


def sanitize_filename(name, fallback="file"):
    base = Path(str(name or "")).name
    cleaned = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", base).strip(" .")
    return cleaned or fallback


def parse_cd_filename(header_val):
    if not header_val:
        return None
    m_star = re.search(r"filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;\s]+)", header_val)
    if m_star:
        try:
            return urllib.parse.unquote(m_star.group(1).strip("\"'"))
        except Exception:
            pass
    m_std = re.search(r'filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)', header_val)
    if m_std:
        return (m_std.group(1) or m_std.group(2) or "").strip()
    return None


def lk_refresh_session(lk_cookie):
    req = urllib.request.Request(
        f"{LK_BASE}/api/profile/current",
        method="GET",
        headers={
            "Accept": "application/json",
            "X-Requested-With": "XMLHttpRequest",
            "Cookie": f"lk_etu_ru_session={lk_cookie}",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            new_c = extract_cookie_value(resp.headers.get_all("Set-Cookie"), "lk_etu_ru_session")
            return True, new_c or lk_cookie
    except Exception:
        return False, lk_cookie


def lk_fetch_file(url, lk_cookie, max_bytes=20 * 1024 * 1024):
    opener = urllib.request.build_opener(NoRedirectHandler())
    current_cookie = lk_cookie

    def run_once(sess):
        cur_url = url
        refreshed = None
        for _ in range(6):
            parsed = urllib.parse.urlparse(cur_url)
            is_lk = parsed.scheme.lower() == "https" and (parsed.hostname or "").lower() == "lk.etu.ru"
            hdrs = {"Accept": "*/*"}
            if is_lk:
                hdrs["Cookie"] = f"lk_etu_ru_session={sess}"
                hdrs["Referer"] = f"{LK_BASE}/student"
            req = urllib.request.Request(cur_url, method="GET", headers=hdrs)
            try:
                with opener.open(req, timeout=25) as resp:
                    if is_lk:
                        nc = extract_cookie_value(resp.headers.get_all("Set-Cookie"), "lk_etu_ru_session")
                        if nc:
                            refreshed = nc
                    ctype = (resp.headers.get("Content-Type") or "").split(";", 1)[0].strip() or "application/octet-stream"
                    fname = parse_cd_filename(resp.headers.get("Content-Disposition"))
                    chunks = []
                    total = 0
                    while True:
                        buf = resp.read(65536)
                        if not buf:
                            break
                        total += len(buf)
                        if total > max_bytes:
                            raise RuntimeError("Файл слишком большой для предпросмотра/загрузки.")
                        chunks.append(buf)
                    data = b"".join(chunks)
                    if "text/html" in ctype.lower() and is_lk:
                        head = data[:512].decode("utf-8", errors="ignore").lower()
                        if "id.etu.ru" in head or "/etuid/auth" in head or "<title>вход" in head:
                            return "auth", None
                    return "ok", (data, ctype, fname, cur_url, refreshed)
            except urllib.error.HTTPError as e:
                if e.code in (301, 302, 303, 307, 308):
                    if is_lk:
                        nc = extract_cookie_value(e.headers.get_all("Set-Cookie"), "lk_etu_ru_session")
                        if nc:
                            refreshed = nc
                            sess = nc
                    loc = e.headers.get("Location")
                    if not loc:
                        raise RuntimeError(f"Ошибка переадресации ({e.code})")
                    nxt = urllib.parse.urljoin(cur_url, loc)
                    np = urllib.parse.urlparse(nxt)
                    nhost = (np.hostname or "").lower()
                    if nhost == "id.etu.ru" or "/etuid/auth" in np.path or np.path.rstrip("/") == "/login":
                        return "auth", None
                    if np.scheme.lower() != "https" or np.username or np.password:
                        raise RuntimeError("Небезопасное перенаправление при загрузке файла.")
                    cur_url = nxt
                    continue
                if e.code in (401, 403, 419):
                    return "auth", None
                raise RuntimeError(f"LK File HTTP {e.code}")
        raise RuntimeError("Слишком много перенаправлений при загрузке файла.")

    status, payload = run_once(current_cookie)
    if status == "auth":
        ok, new_c = lk_refresh_session(current_cookie)
        if not ok:
            raise PermissionError("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        current_cookie = new_c
        status, payload = run_once(current_cookie)
        if status == "auth":
            raise PermissionError("Сессия ЛК ЛЭТИ истекла — перезайдите через ETU ID.")
        data, ctype, fname, final_url, refreshed = payload
        return data, ctype, fname, final_url, refreshed or new_c
    return payload


def _clean_html_text(fragment):
    no_tags = re.sub(r"<[^>]+>", " ", str(fragment or ""))
    text = html_lib.unescape(no_tags)
    return re.sub(r"\s+", " ", text).strip()


def _extract_div_blocks(src, start_marker_re):
    blocks = []
    for m in start_marker_re.finditer(src):
        pos = m.start()
        depth = 0
        cursor = pos
        end_pos = len(src)
        while cursor < len(src):
            nxt = re.search(r"<(/?)div\b[^>]*>", src[cursor:], flags=re.I)
            if not nxt:
                break
            if nxt.group(1) == "/":
                depth -= 1
                if depth <= 0:
                    end_pos = cursor + nxt.end()
                    break
            else:
                depth += 1
            cursor += nxt.end()
        blocks.append((pos, src[pos:end_pos]))
    return blocks


def parse_tvstend_html(html_text, screen_key, default_cat):
    src = re.sub(r"<!--.*?-->", " ", str(html_text or ""), flags=re.S)
    src = re.sub(r"<(script|style)\b[^>]*>.*?</\1>", " ", src, flags=re.S | re.I)

    tokens = []
    for hm in re.finditer(r"<h4([^>]*)>(.*?)</h4>", src, flags=re.S | re.I):
        attrs = hm.group(1) or ""
        if re.search(r"\beng\b", attrs, flags=re.I):
            continue
        title = _clean_html_text(hm.group(2))
        if title:
            tokens.append((hm.start(), "cat", title))

    bludo_re = re.compile(r'<div\b[^>]*class=["\'][^"\']*\bbludo\b[^"\']*["\'][^>]*>', flags=re.I)
    for pos, block in _extract_div_blocks(src, bludo_re):
        tokens.append((pos, "item", block))

    tokens.sort(key=lambda t: t[0])
    cat_map = {}
    cat_order = []
    current_cat = default_cat

    def get_cat(title):
        if title not in cat_map:
            cat_map[title] = {
                "id": f"{screen_key}_{len(cat_order)}",
                "screen": screen_key,
                "title": title,
                "items": [],
                "_seen": set(),
            }
            cat_order.append(title)
        return cat_map[title]

    for _, kind, val in tokens:
        if kind == "cat":
            current_cat = val
            continue
        block = val
        name_m = re.search(r"<h2[^>]*>(.*?)</h2>", block, flags=re.S | re.I)
        name = _clean_html_text(name_m.group(1)) if name_m else ""
        if not name:
            name_wrap = re.search(r'<div\b[^>]*class=["\'][^"\']*\bname\b[^"\']*["\'][^>]*>(.*?)</div>', block, flags=re.S | re.I)
            if name_wrap:
                name = _clean_html_text(re.sub(r"<p\b[^>]*>.*?</p>", " ", name_wrap.group(1), flags=re.S | re.I))
        if not name or name.lower() == "нет данных":
            continue

        desc = ""
        p_m = re.search(r"<p\b[^>]*>(.*?)</p>", block, flags=re.S | re.I)
        if p_m:
            desc = _clean_html_text(p_m.group(1))
            if desc.lower() == name.lower():
                desc = ""

        weight = ""
        w_m = re.search(r'class=["\'][^"\']*\b(?:massa|gr)\b[^"\']*["\'][^>]*>(.*?)</div>', block, flags=re.S | re.I)
        if w_m:
            weight = _clean_html_text(w_m.group(1))

        kcal = ""
        k_m = re.search(r'class=["\'][^"\']*\bkalor\b[^"\']*["\'][^>]*>(.*?)</div>', block, flags=re.S | re.I)
        if k_m:
            kcal = _clean_html_text(k_m.group(1))

        price = ""
        pr_m = re.search(r"<h3[^>]*>(.*?)</h3>", block, flags=re.S | re.I)
        if pr_m:
            price = _clean_html_text(pr_m.group(1))
        if not price:
            cen_m = re.search(r'class=["\'][^"\']*\b(?:price|price-qr|cen)\b[^"\']*["\'][^>]*>(.*?)</', block, flags=re.S | re.I)
            if cen_m:
                price = _clean_html_text(cen_m.group(1))

        cat = get_cat(current_cat)
        dedup_key = f"{name.lower()}|{price}"
        if dedup_key in cat["_seen"]:
            continue
        cat["_seen"].add(dedup_key)
        cat["items"].append({
            "name": name,
            "desc": desc,
            "weight": weight,
            "kcal": kcal,
            "price": price,
        })

    out = []
    for title in cat_order:
        c = cat_map[title]
        if c["items"]:
            c.pop("_seen", None)
            out.append(c)
    return out


def fetch_canteen_menu(force=False):
    global CANTEEN_CACHE
    now = time.time()
    if not force and CANTEEN_CACHE and (now - CANTEEN_CACHE[0]) < CANTEEN_TTL_SECONDS:
        res = dict(CANTEEN_CACHE[1])
        res["cached"] = True
        res["stale"] = False
        return res

    screens = [
        ("main", CANTEEN_MAIN_URL, "Основное меню"),
        ("drinks", CANTEEN_DRINKS_URL, "Напитки"),
    ]
    categories = []
    success_count = 0
    for skey, url, default_cat in screens:
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "EtuPulse/1.0", "Accept": "text/html"})
            with urllib.request.urlopen(req, timeout=15) as r:
                raw_html = r.read().decode("utf-8", errors="ignore")
            success_count += 1
            categories.extend(parse_tvstend_html(raw_html, skey, default_cat))
        except Exception:
            pass

    if success_count == 0 and CANTEEN_CACHE:
        res = dict(CANTEEN_CACHE[1])
        res["cached"] = True
        res["stale"] = True
        res["note"] = "Табло временно недоступно — показано меню из последнего кэша."
        return res

    updated_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    offline = success_count == 0
    note = ""
    if offline:
        note = "Табло буфета временно недоступно."
    elif not categories:
        note = "На онлайн-табло буфета сейчас нет активного меню — обычно оно отображается в рабочие часы."

    payload = {
        "updatedAt": updated_at,
        "cached": False,
        "stale": False,
        "empty": len(categories) == 0,
        "offline": offline,
        "note": note,
        "sourceUrl": "http://latte.tvstend.ru/",
        "fallbackUrls": {"main": CANTEEN_MAIN_URL, "drinks": CANTEEN_DRINKS_URL},
        "categories": categories,
    }
    if not offline:
        CANTEEN_CACHE = (now, payload)
    return payload


def get_group_stats_cached(cookie, group_id):
    cookie_hash = hashlib.sha256(str(cookie).encode("utf-8")).hexdigest()
    key = (cookie_hash, str(group_id))
    now = time.time()
    entry = GROUP_STATS_CACHE.get(key)
    if entry and (now - entry[0]) < GROUP_STATS_TTL_SECONDS:
        return entry[1]
    data = attendance_request("GET", f"/schedule/stats/group/{urllib.parse.quote(str(group_id))}", cookie=cookie)
    GROUP_STATS_CACHE[key] = (now, data)
    return data


def enrich_leader_students(cookie, lesson_id, group_id=None):
    data = attendance_request(
        "GET", f"/schedule/check-in/leader/{urllib.parse.quote(str(lesson_id))}", cookie=cookie
    )
    users = data.get("users") or []
    hints_map = {}
    if group_id:
        try:
            gstats = get_group_stats_cached(cookie, group_id)
            for les in gstats.get("lessons") or []:
                for inst in les.get("lessonInstances") or []:
                    if str(inst.get("id")) == str(lesson_id):
                        for rep in inst.get("userLessonInstanceReports") or []:
                            uid = rep.get("userId") or (rep.get("user") or {}).get("id")
                            if uid is not None:
                                hints_map[int(uid)] = {
                                    "teacherReported": bool(rep.get("teacherReported")),
                                    "accessReported": rep.get("accessReported"),
                                }
                        break
                if hints_map:
                    break
        except Exception:
            pass

    if hints_map:
        for item in users:
            uid = (item.get("user") or {}).get("id")
            if uid is not None and int(uid) in hints_map:
                h = hints_map[int(uid)]
                item["teacherReported"] = h["teacherReported"]
                if h["accessReported"] is not None:
                    item["accessReported"] = bool(h["accessReported"])

    return {"users": users, "hasHints": bool(hints_map)}


def attendance_request(method, path, cookie, body=None):
    url = f"{ATTENDANCE_BASE}{path}"
    headers = {
        "Accept": "application/json",
        "Cookie": f"connect.digital-attendance={cookie}",
    }
    data_bytes = None
    if body is not None:
        data_bytes = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=data_bytes, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw.strip() else {}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="ignore")
        if e.code in (401, 403):
            raise PermissionError("Сессия истекла или требуется авторизация.")
        raise RuntimeError(f"HTTP {e.code}: {raw[:220]}")


class EtuPulseHandler(BaseHTTPRequestHandler):
    server_version = "EtuPulsePWA/1.0"

    def log_message(self, format, *args):
        # Keep console clean while logging requests
        print(f"[{datetime.datetime.now().strftime('%H:%M:%S')}] {self.address_string()} - {format % args}", flush=True)

    def read_json_body(self):
        raw_len = self.headers.get("Content-Length", "0") or "0"
        try:
            length = int(raw_len)
        except ValueError:
            raise ValueError("Некорректный заголовок Content-Length.")
        if length < 0:
            raise ValueError("Некорректный размер тела запроса.")
        if length > MAX_JSON_BODY_BYTES:
            raise OverflowError("Слишком большой размер запроса.")
        if length == 0:
            return {}
        raw = self.rfile.read(length).decode("utf-8")
        try:
            return json.loads(raw)
        except json.JSONDecodeError:
            raise ValueError("Некорректный JSON в теле запроса.")

    def add_security_headers(self, is_html=False):
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
        self.send_header("X-Frame-Options", "DENY")
        if is_html:
            self.send_header(
                "Content-Security-Policy",
                "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; "
                "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
            )

    def get_cookie_by_name(self, name):
        raw_cookie = self.headers.get("Cookie", "")
        if not raw_cookie:
            return None
        c = SimpleCookie()
        try:
            c.load(raw_cookie)
            if name in c:
                val = c[name].value.strip()
                return val or None
        except Exception:
            pass
        m = re.search(rf"(?:^|;\s*){re.escape(name)}=([^;]+)", raw_cookie)
        return m.group(1).strip() if m else None

    def get_session_cookie(self):
        return self.get_cookie_by_name("etu_att_session")

    def get_lk_cookie(self):
        return self.get_cookie_by_name("etu_lk_session")

    def send_json(self, status, obj, extra_headers=None):
        payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.add_security_headers(is_html=False)
        if extra_headers:
            for k, v in extra_headers:
                self.send_header(k, v)
        self.end_headers()
        self.wfile.write(payload)

    def send_file(self, file_path: Path):
        if not file_path.exists() or not file_path.is_file():
            self.send_error(404, "Not found")
            return
        mime, _ = mimetypes.guess_type(str(file_path))
        if not mime:
            mime = "application/octet-stream"
        is_html = mime == "text/html"
        if mime.startswith("text/") or mime in ("application/javascript", "application/json"):
            mime += "; charset=utf-8"
        data = file_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.add_security_headers(is_html=is_html)
        self.end_headers()
        self.wfile.write(data)

    def handle_error_response(self, err):
        if isinstance(err, PermissionError):
            self.send_json(401, {"error": str(err)})
        elif isinstance(err, OverflowError):
            self.send_json(413, {"error": str(err)})
        elif isinstance(err, ValueError):
            self.send_json(400, {"error": str(err)})
        else:
            self.send_json(502, {"error": str(err)})

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        try:
            # --- Server Info ---
            if path == "/api/info":
                self.send_json(200, {"ips": get_lan_ips(), "port": PORT, "version": get_local_app_version()})
                return

            if path == "/api/app/update":
                force = (qs.get("refresh") or ["0"])[0] == "1"
                self.send_json(200, check_app_update(force=force))
                return

            # --- Public Schedule API ---
            if path == "/api/public/semester":
                data = cached_get_json("semester", f"{MOBILE_BASE}/semester")
                self.send_json(200, data)
                return

            if path == "/api/public/groups":
                data = cached_get_json("groups", f"{MOBILE_BASE}/groups")
                self.send_json(200, data)
                return

            if path == "/api/public/schedule":
                group = (qs.get("group") or [""])[0].strip()
                if not group:
                    self.send_json(400, {"error": "Не указана группа"})
                    return
                enc = urllib.parse.quote(group)
                data = cached_get_json(f"sched:{group}", f"{MOBILE_BASE}/schedule?groupNumber={enc}")
                self.send_json(200, data)
                return

            if path == "/api/public/exam":
                group = (qs.get("group") or [""])[0].strip()
                if not group:
                    self.send_json(400, {"error": "Не указана группа"})
                    return
                enc = urllib.parse.quote(group)
                data = cached_get_json(f"exam:{group}", f"{MOBILE_BASE}/exam?groupNumber={enc}")
                self.send_json(200, data)
                return

            if path == "/api/public/teachers":
                data = cached_get_json(
                    "teachers",
                    f"{DIGITAL_GENERAL_BASE}/dicts/teachers?showOnlyHavingLessons=true&semesterSeasonId=current",
                )
                self.send_json(200, data)
                return

            if path == "/api/public/teacher-schedule":
                tid = (qs.get("teacherId") or [""])[0].strip()
                if not tid or not tid.isdigit():
                    self.send_json(400, {"error": "Не указан преподаватель"})
                    return
                enc = urllib.parse.quote(tid)
                data = cached_get_json(f"tsched:{tid}", f"{MOBILE_BASE}/schedule?anyTeacherId={enc}")
                self.send_json(200, data)
                return

            if path == "/api/public/free-rooms":
                day_raw = (qs.get("day") or ["0"])[0].strip()
                week_raw = (qs.get("week") or ["1"])[0].strip()
                if not day_raw.isdigit() or not (0 <= int(day_raw) <= 5):
                    self.send_json(400, {"error": "Некорректный день"})
                    return
                week_str = week_raw if week_raw in ("1", "2") else "1"
                data = build_free_rooms(int(day_raw), week_str)
                self.send_json(200, data)
                return

            if path == "/api/canteen/menu":
                force = (qs.get("force") or ["0"])[0] == "1"
                data = fetch_canteen_menu(force=force)
                self.send_json(200, data)
                return

            # --- Auth ---
            if path == "/api/auth/me":
                cookie = self.get_session_cookie()
                if not cookie:
                    self.send_json(401, {"error": "Не авторизован"})
                    return
                data = attendance_request("GET", "/auth/current-user", cookie=cookie)
                if not data.get("user"):
                    self.send_json(401, {"error": "Сессия недействительна"})
                    return
                data["lkConnected"] = bool(self.get_lk_cookie())
                self.send_json(200, data)
                return

            # --- LK.ETU.RU API (Gradebook, Hostel, Scholarships) ---
            if path.startswith("/api/lk/"):
                lk_cookie = self.get_lk_cookie()
                if not lk_cookie:
                    self.send_json(401, {"error": "ЛК ЛЭТИ не подключён. Войдите заново через ETU ID."})
                    return

                if path == "/api/lk/profile":
                    data = lk_request("GET", "/api/profile/current", lk_cookie=lk_cookie)
                    self.send_json(200, data)
                    return

                if path == "/api/lk/max-link":
                    raw = lk_request("GET", "/api/profile/messenger-max-edu-group-link", lk_cookie=lk_cookie)
                    url = extract_first_url(raw)
                    res_obj = {"url": url}
                    if isinstance(raw, dict) and raw.get("edu_group_name"):
                        res_obj["groupName"] = raw.get("edu_group_name")
                    self.send_json(200, res_obj)
                    return

                if path == "/api/lk/medical":
                    profile = lk_request("GET", "/api/profile/current", lk_cookie=lk_cookie)
                    if not isinstance(profile, dict):
                        profile = {}
                    uid = profile.get("id") or (profile.get("user") or {}).get("id")
                    if not uid:
                        self.send_json(200, {"active": [], "entries": [], "exemption": None})
                        return
                    enc_uid = urllib.parse.quote(str(uid))
                    try:
                        active_raw = lk_request("GET", f"/api/medical-document/active/user/{enc_uid}?page=1", lk_cookie=lk_cookie)
                    except PermissionError:
                        raise
                    except Exception:
                        active_raw = {}
                    try:
                        entries_raw = lk_request("GET", f"/api/medical-document/user/{enc_uid}?page=1", lk_cookie=lk_cookie)
                    except PermissionError:
                        raise
                    except Exception:
                        entries_raw = {}

                    def norm_med(payload):
                        arr = extract_list(payload, "data")
                        return [x for x in arr if isinstance(x, dict) and x.get("id") != -1]

                    raw_active = [x for x in extract_list(active_raw, "data") if isinstance(x, dict)]
                    active = norm_med(active_raw)
                    entries = norm_med(entries_raw)
                    exemption = None
                    for item in raw_active:
                        st = item.get("student")
                        wk = item.get("worker")
                        ex = (st.get("fluorography_medical_exemption") if isinstance(st, dict) else None) or (
                            wk.get("fluorography_medical_exemption") if isinstance(wk, dict) else None
                        )
                        if ex:
                            exemption = ex
                            break
                    self.send_json(200, {"active": active, "entries": entries, "exemption": exemption})
                    return

                if path == "/api/lk/gradebook":
                    profile = lk_request("GET", "/api/profile/current", lk_cookie=lk_cookie)
                    if not isinstance(profile, dict):
                        profile = {}
                    raw_edus = profile.get("educations")
                    educations = [e for e in raw_edus if isinstance(e, dict)] if isinstance(raw_edus, list) else []
                    req_edu_id = (qs.get("educationId") or [""])[0].strip()
                    edu_id = None
                    if req_edu_id and req_edu_id.isdigit():
                        edu_id = int(req_edu_id)
                    else:
                        active = next(
                            (
                                e
                                for e in educations
                                if isinstance(e.get("dict_education_statuses"), dict)
                                and e["dict_education_statuses"].get("id") in (1, 2)
                            ),
                            educations[0] if educations else None,
                        )
                        if active:
                            edu_id = active.get("id")

                    grades_data = {}
                    if edu_id is not None:
                        try:
                            gd = lk_request("GET", f"/api/education/{edu_id}/grades", lk_cookie=lk_cookie)
                            if isinstance(gd, dict):
                                grades_data = gd
                        except PermissionError:
                            raise
                        except Exception:
                            grades_data = {}
                    grades_list = grades_data.get("grades")
                    tickets_list = grades_data.get("regrade_tickets")
                    self.send_json(200, {
                        "educations": educations,
                        "educationId": edu_id,
                        "grades": grades_list if isinstance(grades_list, list) else [],
                        "regradeTickets": tickets_list if isinstance(tickets_list, list) else [],
                    })
                    return

                if path == "/api/lk/hostel":
                    try:
                        raw_contracts = lk_request("GET", "/api/hostel-accommodation-contracts", lk_cookie=lk_cookie)
                    except PermissionError:
                        raise
                    except Exception:
                        raw_contracts = []
                    contracts = extract_list(raw_contracts, "data", "contracts")
                    if not contracts:
                        try:
                            alt = lk_request("GET", "/api/hostel-contracts", lk_cookie=lk_cookie)
                            contracts = extract_list(alt, "data", "contracts")
                        except PermissionError:
                            raise
                        except Exception:
                            contracts = []
                    enriched = []
                    for c in contracts:
                        if not isinstance(c, dict):
                            continue
                        c_copy = dict(c)
                        cid = c.get("id")
                        ops = {}
                        if cid is not None and str(cid).strip() != "":
                            try:
                                raw_ops = lk_request(
                                    "GET", f"/api/hostel-accommodation-contracts/{cid}/operations", lk_cookie=lk_cookie
                                )
                                if isinstance(raw_ops, dict):
                                    ops = raw_ops
                            except PermissionError:
                                raise
                            except Exception:
                                ops = {}
                        c_copy["operations"] = ops
                        enriched.append(c_copy)
                    self.send_json(200, {"contracts": enriched})
                    return

                if path == "/api/lk/scholarships":
                    try:
                        raw_pg = lk_request("GET", "/api/scholarships", lk_cookie=lk_cookie)
                    except PermissionError:
                        raise
                    except Exception:
                        raw_pg = []
                    paygrounds = extract_list(raw_pg, "data", "scholarships")
                    items = []
                    for pg in paygrounds[:5]:
                        if not isinstance(pg, dict):
                            continue
                        pg_copy = dict(pg)
                        pid = pg.get("id")
                        pays = []
                        if pid is not None and str(pid).strip() != "":
                            try:
                                raw_pays = lk_request("GET", f"/api/scholarships/{pid}/pays", lk_cookie=lk_cookie)
                                pays = extract_list(raw_pays, "data", "pays")
                            except PermissionError:
                                raise
                            except Exception:
                                pays = []
                        pg_copy["pays"] = pays
                        items.append(pg_copy)
                    self.send_json(200, {"scholarships": items})
                    return

                if path == "/api/lk/notifications":
                    raw = lk_request("GET", "/api/profile/notifications", lk_cookie=lk_cookie)
                    notifs = raw if isinstance(raw, list) else (raw.get("notifications") or raw.get("data") or [])
                    unread = sum(1 for n in notifs if isinstance(n, dict) and not n.get("read_at"))
                    self.send_json(200, {"notifications": notifs, "unreadCount": unread})
                    return

                if path == "/api/lk/file":
                    raw_url = (qs.get("url") or [""])[0]
                    target_url = validate_lk_file_url(raw_url)
                    if not target_url:
                        self.send_json(400, {"error": "Недопустимая ссылка на файл ЛК"})
                        return
                    data, ctype, srv_name, final_url, refreshed_cookie = lk_fetch_file(target_url, lk_cookie)
                    req_name = (qs.get("name") or [""])[0].strip()
                    url_name = urllib.parse.unquote(Path(urllib.parse.urlparse(final_url).path).name)
                    fname = sanitize_filename(req_name or srv_name or url_name, "file")
                    if ctype == "application/octet-stream":
                        guessed, _ = mimetypes.guess_type(fname)
                        if guessed:
                            ctype = guessed
                    is_dl = (qs.get("download") or ["0"])[0] == "1"
                    can_inline = (not is_dl) and (ctype.lower() in SAFE_INLINE_IMAGE_TYPES)
                    disp = "inline" if can_inline else "attachment"
                    ascii_name = re.sub(r"[^A-Za-z0-9._-]", "_", fname) or "file"
                    utf8_name = urllib.parse.quote(fname, safe="")
                    self.send_response(200)
                    self.send_header("Content-Type", ctype if can_inline else "application/octet-stream" if ctype.lower() in ("text/html", "image/svg+xml", "application/xhtml+xml") else ctype)
                    self.send_header("Content-Length", str(len(data)))
                    self.send_header("Cache-Control", "private, max-age=300")
                    self.send_header("X-Content-Type-Options", "nosniff")
                    self.send_header("Referrer-Policy", "strict-origin-when-cross-origin")
                    self.send_header(
                        "Content-Disposition",
                        f'{disp}; filename="{ascii_name}"; filename*=UTF-8\'\'{utf8_name}',
                    )
                    if refreshed_cookie and refreshed_cookie != lk_cookie:
                        self.send_header(
                            "Set-Cookie",
                            f"etu_lk_session={refreshed_cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=5184000",
                        )
                    self.end_headers()
                    self.wfile.write(data)
                    return

                if path == "/api/lk/counters":
                    raw = lk_request("GET", "/api/profile/menu_counters", lk_cookie=lk_cookie)
                    msgs = ((raw.get("messages_to") or {}).get("count") or 0) if isinstance(raw, dict) else 0
                    anns = ((raw.get("announcements") or {}).get("count") or 0) if isinstance(raw, dict) else 0
                    self.send_json(200, {"messages": msgs, "announcements": anns, "raw": raw})
                    return

                if path == "/api/lk/messages":
                    page_raw = (qs.get("page") or ["1"])[0].strip()
                    page = max(1, int(page_raw)) if page_raw.isdigit() else 1
                    profile = lk_request("GET", "/api/profile/current", lk_cookie=lk_cookie)
                    my_id = profile.get("id") or (profile.get("user") or {}).get("id")
                    raw = lk_request(
                        "GET",
                        f"/api/message/dialogs?current_page={page}&page_size=25",
                        lk_cookie=lk_cookie,
                    )
                    if isinstance(raw, list) and len(raw) >= 2:
                        pag, dialogs = raw[0], raw[1]
                    elif isinstance(raw, dict):
                        pag, dialogs = raw.get("pagination") or {}, raw.get("dialogs") or raw.get("data") or []
                    else:
                        pag, dialogs = {}, []
                    self.send_json(200, {"myUserId": my_id, "pagination": pag, "dialogs": dialogs})
                    return

                if path.startswith("/api/lk/messages/dialog/"):
                    uid = path.split("/api/lk/messages/dialog/", 1)[1].strip("/")
                    if not uid or not uid.isdigit():
                        self.send_json(400, {"error": "Не указан собеседник"})
                        return
                    page_raw = (qs.get("page") or ["1"])[0].strip()
                    page = max(1, int(page_raw)) if page_raw.isdigit() else 1
                    contact = {}
                    try:
                        contact = lk_request("GET", f"/api/contact-list/contact-info/{uid}", lk_cookie=lk_cookie)
                    except Exception:
                        contact = {}
                    raw = lk_request(
                        "GET",
                        f"/api/message/with-user/{uid}?id={uid}&current_page={page}&page_size=20",
                        lk_cookie=lk_cookie,
                    )
                    if isinstance(raw, list) and len(raw) >= 2:
                        pag, msgs = raw[0], raw[1]
                    elif isinstance(raw, dict):
                        pag, msgs = raw.get("pagination") or {}, raw.get("messages") or raw.get("data") or []
                    else:
                        pag, msgs = {}, []
                    self.send_json(200, {"contact": contact, "pagination": pag, "messages": msgs})
                    return

                if path == "/api/lk/announcements":
                    page_raw = (qs.get("page") or ["1"])[0].strip()
                    page = max(1, int(page_raw)) if page_raw.isdigit() else 1
                    raw = lk_request(
                        "GET",
                        f"/api/user-announcement?current_page={page}&page_size=30",
                        lk_cookie=lk_cookie,
                    )
                    if isinstance(raw, list) and len(raw) >= 2:
                        pag, items = raw[0], raw[1]
                    elif isinstance(raw, dict):
                        pag, items = raw.get("pagination") or {}, raw.get("announcements") or raw.get("data") or []
                    else:
                        pag, items = {}, []
                    unread = sum(1 for a in items if isinstance(a, dict) and a.get("is_read") == 0)
                    self.send_json(200, {"pagination": pag, "announcements": items, "unreadCount": unread})
                    return

                self.send_json(404, {"error": "Неизвестный маршрут LK"})
                return

            # --- Authenticated Attendance API ---
            if path.startswith("/api/attendance/"):
                cookie = self.get_session_cookie()
                if not cookie:
                    self.send_json(401, {"error": "Требуется вход через ETU ID"})
                    return

                if path == "/api/attendance/check-in":
                    date_val = (qs.get("date") or [""])[0].strip()
                    suffix = f"?date={urllib.parse.quote(date_val)}" if date_val else ""
                    data = attendance_request("GET", f"/schedule/check-in{suffix}", cookie=cookie)
                    self.send_json(200, data)
                    return

                if path.startswith("/api/attendance/leader/"):
                    lesson_id = path.split("/api/attendance/leader/", 1)[1].strip("/")
                    group_id = (qs.get("groupId") or [""])[0].strip() or None
                    data = enrich_leader_students(cookie=cookie, lesson_id=lesson_id, group_id=group_id)
                    self.send_json(200, data)
                    return

                if path == "/api/attendance/leader-group":
                    data = attendance_request("GET", "/schedule/changes/leader/my-group", cookie=cookie)
                    self.send_json(200, data)
                    return

                if path == "/api/attendance/leader-transfers":
                    data = attendance_request("GET", "/schedule/changes/leader", cookie=cookie)
                    self.send_json(200, data)
                    return

                if path == "/api/attendance/stats/student":
                    data = attendance_request("GET", "/schedule/stats/student", cookie=cookie)
                    self.send_json(200, data)
                    return

                if path.startswith("/api/attendance/stats/group/"):
                    gid = path.split("/api/attendance/stats/group/", 1)[1].strip("/")
                    data = attendance_request("GET", f"/schedule/stats/group/{urllib.parse.quote(gid)}", cookie=cookie)
                    self.send_json(200, data)
                    return

                if path == "/api/attendance/pacs":
                    sort_q = urllib.parse.quote('{"time":"desc"}')
                    data = attendance_request(
                        "GET", f"/integrations/user-access/me?limit=40&offset=0&sort={sort_q}", cookie=cookie
                    )
                    self.send_json(200, data)
                    return

                self.send_json(404, {"error": "Неизвестный маршрут"})
                return

            # --- Static PWA files ---
            if path == "/" or path == "":
                self.send_file(STATIC_DIR / "index.html")
                return

            rel = path.lstrip("/")
            target = (STATIC_DIR / rel).resolve()
            if STATIC_DIR.resolve() in target.parents and target.is_file():
                self.send_file(target)
                return

            # SPA fallback
            self.send_file(STATIC_DIR / "index.html")
        except Exception as err:
            self.handle_error_response(err)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        try:
            body = self.read_json_body()

            if path == "/api/auth/login":
                email = str(body.get("email") or "").strip()
                password = str(body.get("password") or "")
                if not email or not password:
                    self.send_json(400, {"error": "Введите почту/логин ETU ID и пароль."})
                    return
                att_cookie, lk_cookie, user = etu_id_login(email, password)
                headers = [
                    (
                        "Set-Cookie",
                        f"etu_att_session={att_cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=5184000",
                    )
                ]
                if lk_cookie:
                    headers.append((
                        "Set-Cookie",
                        f"etu_lk_session={lk_cookie}; Path=/; HttpOnly; SameSite=Lax; Max-Age=5184000",
                    ))
                self.send_json(200, {"user": user, "lkConnected": bool(lk_cookie)}, extra_headers=headers)
                return

            if path == "/api/auth/cookie":
                raw = str(body.get("cookie") or "").strip()
                if raw.startswith("connect.digital-attendance="):
                    raw = raw.split("=", 1)[1].strip()
                if not raw:
                    self.send_json(400, {"error": "Вставьте значение cookie connect.digital-attendance."})
                    return
                if not is_valid_cookie_token(raw):
                    self.send_json(400, {"error": "Некорректный формат cookie (уберите лишние символы и переносы строк)."})
                    return
                data = attendance_request("GET", "/auth/current-user", cookie=raw)
                if not data.get("user"):
                    self.send_json(401, {"error": "Cookie недействительна."})
                    return
                cookie_hdr = (
                    "Set-Cookie",
                    f"etu_att_session={raw}; Path=/; HttpOnly; SameSite=Lax; Max-Age=5184000",
                )
                self.send_json(200, {"user": data["user"], "lkConnected": bool(self.get_lk_cookie())}, extra_headers=[cookie_hdr])
                return

            if path == "/api/auth/logout":
                cookie = self.get_session_cookie()
                if cookie:
                    try:
                        attendance_request("GET", "/auth/logout", cookie=cookie)
                    except Exception:
                        pass
                headers = [
                    ("Set-Cookie", "etu_att_session=; Path=/; HttpOnly; Max-Age=0"),
                    ("Set-Cookie", "etu_lk_session=; Path=/; HttpOnly; Max-Age=0"),
                ]
                self.send_json(200, {"ok": True}, extra_headers=headers)
                return

            if path.startswith("/api/lk/"):
                lk_cookie = self.get_lk_cookie()
                if not lk_cookie:
                    self.send_json(401, {"error": "ЛК ЛЭТИ не подключён. Войдите заново через ETU ID."})
                    return

                if path == "/api/lk/notifications/read":
                    nid = str(body.get("id") or "").strip()
                    target = (
                        f"/api/profile/notifications/read/{urllib.parse.quote(nid)}"
                        if nid
                        else "/api/profile/notifications/read"
                    )
                    lk_patch(target, lk_cookie)
                    self.send_json(200, {"ok": True})
                    return

                if path == "/api/lk/messages/send":
                    to_id = str(body.get("to") or "").strip()
                    content = str(body.get("content") or "").strip()
                    if not to_id or not to_id.isdigit() or not content:
                        self.send_json(400, {"error": "Укажите получателя и текст сообщения."})
                        return
                    res = lk_post_form("/api/message/send", lk_cookie, {"to": to_id, "content": content})
                    self.send_json(200, res)
                    return

                if path == "/api/lk/announcements/read":
                    aid = str(body.get("id") or "").strip()
                    if not aid or not aid.isdigit():
                        self.send_json(400, {"error": "Не указано объявление"})
                        return
                    lk_patch(f"/api/user-announcement/{urllib.parse.quote(aid)}/read", lk_cookie)
                    self.send_json(200, {"ok": True})
                    return

                self.send_json(404, {"error": "Неизвестный маршрут LK"})
                return

            cookie = self.get_session_cookie()
            if not cookie:
                self.send_json(401, {"error": "Требуется вход через ETU ID"})
                return

            if path.startswith("/api/attendance/leader/"):
                lesson_id = path.split("/api/attendance/leader/", 1)[1].strip("/")
                data = attendance_request(
                    "POST", f"/schedule/check-in/leader/{urllib.parse.quote(lesson_id)}", cookie=cookie, body=body
                )
                self.send_json(200, data)
                return

            if path == "/api/attendance/leader-transfers":
                user_id = int(body.get("userId"))
                start_str = str(body.get("startDate") or "")
                end_str = str(body.get("endDate") or "")
                start_d = datetime.date.fromisoformat(start_str)
                end_d = datetime.date.fromisoformat(end_str)
                if end_d < start_d:
                    self.send_json(400, {"error": "Дата окончания раньше даты начала."})
                    return

                # Revoke existing temp leader if present
                existing = attendance_request("GET", "/schedule/changes/leader", cookie=cookie)
                if isinstance(existing, list) and existing:
                    old_uid = existing[0]["user"]["id"]
                    old_ids = [str(x["lessonInstanceId"]) for x in existing]
                    attendance_request(
                        "DELETE",
                        "/schedule/changes/leader",
                        cookie=cookie,
                        body={"user": {"id": old_uid}, "lessonInstanceId": old_ids},
                    )

                # Gather lesson instances across all weeks in [start_d, end_d]
                anchors = []
                cur = start_d
                while cur <= end_d:
                    anchors.append(cur.isoformat())
                    cur += datetime.timedelta(days=7)
                if end_d.isoformat() not in anchors:
                    anchors.append(end_d.isoformat())

                collected = []
                seen = set()
                for anchor in anchors:
                    week_items = attendance_request("GET", f"/schedule/check-in?date={anchor}", cookie=cookie)
                    for item in week_items or []:
                        lid = str(item.get("id"))
                        if lid in seen:
                            continue
                        st_raw = str(item.get("start") or "")[:10]
                        try:
                            st_date = datetime.date.fromisoformat(st_raw)
                        except ValueError:
                            continue
                        if start_d <= st_date <= end_d:
                            seen.add(lid)
                            collected.append(lid)

                if not collected:
                    self.send_json(400, {"error": "В выбранные даты занятий не найдено."})
                    return

                attendance_request(
                    "POST",
                    "/schedule/changes/leader",
                    cookie=cookie,
                    body={"user": {"id": user_id}, "lessonInstanceId": collected},
                )
                updated = attendance_request("GET", "/schedule/changes/leader", cookie=cookie)
                self.send_json(200, updated)
                return

            self.send_json(404, {"error": "Неизвестный маршрут"})
        except Exception as err:
            self.handle_error_response(err)

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        try:
            cookie = self.get_session_cookie()
            if not cookie:
                self.send_json(401, {"error": "Требуется вход через ETU ID"})
                return

            if path == "/api/attendance/leader-transfers":
                existing = attendance_request("GET", "/schedule/changes/leader", cookie=cookie)
                if isinstance(existing, list) and existing:
                    uid = existing[0]["user"]["id"]
                    ids = [str(x["lessonInstanceId"]) for x in existing]
                    attendance_request(
                        "DELETE",
                        "/schedule/changes/leader",
                        cookie=cookie,
                        body={"user": {"id": uid}, "lessonInstanceId": ids},
                    )
                self.send_json(200, {"ok": True})
                return

            self.send_json(404, {"error": "Неизвестный маршрут"})
        except Exception as err:
            self.handle_error_response(err)


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True


def main():
    STATIC_DIR.mkdir(parents=True, exist_ok=True)
    server = ReusableThreadingHTTPServer(("0.0.0.0", PORT), EtuPulseHandler)
    ips = get_lan_ips()
    print("=" * 54)
    print("  ЛЭТИ Пульс (PWA-сервер) запущен!")
    print(f"  На этом ПК:   http://localhost:{PORT}")
    for ip in ips:
        print(f"  На iPhone:    http://{ip}:{PORT}")
    print("=" * 54)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nСервер остановлен.")


if __name__ == "__main__":
    main()
