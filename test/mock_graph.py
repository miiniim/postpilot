"""Tiny mock of the Meta Graph + Threads publishing endpoints, for local publisher tests."""
import json, sys, itertools
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlparse, parse_qs

ids = itertools.count(1000)
polls = {}
containers = {}   # container id -> caption
published = {}    # container id -> media dict
media_list = []
log = open(sys.argv[2] if len(sys.argv) > 2 else "/dev/stdout", "a")

class H(BaseHTTPRequestHandler):
    def _send(self, obj, code=200):
        b = json.dumps(obj).encode()
        self.send_response(code); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def log_message(self, *a): pass
    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query); parts = u.path.strip("/").split("/")
        log.write(f"GET {u.path} {q.get('fields')}\n"); log.flush()
        cid = parts[-1]
        f = (q.get("fields") or [""])[0]
        if u.path.endswith("/media") or u.path.endswith("/published_posts") or (u.path.endswith("/threads") and "permalink" in f):
            return self._send({"data": media_list[::-1]})
        if "status_code" in f:
            if cid in published:
                return self._send({"status_code": "PUBLISHED", "id": cid})
            polls[cid] = polls.get(cid, 0) + 1
            return self._send({"status_code": "FINISHED" if polls[cid] > 1 else "IN_PROGRESS", "id": cid})
        if f.startswith("status"):
            return self._send({"status": "FINISHED", "id": cid})
        if "permalink" in f:
            return self._send({"permalink": f"https://example.com/p/{cid}", "permalink_url": f"https://example.com/p/{cid}"})
        self._send({"id": cid})
    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        body = parse_qs(self.rfile.read(n).decode()) if n else {}
        body = {k: v[0] for k, v in body.items()}
        body.pop("access_token", None)
        u = urlparse(self.path)
        log.write(f"POST {u.path} {json.dumps(body)}\n"); log.flush()
        if u.path.endswith("/video_reels") and body.get("upload_phase") == "start":
            return self._send({"video_id": str(next(ids)), "upload_url": f"http://localhost:{PORT}/rupload"})
        if u.path.endswith("/rupload"):
            return self._send({"success": True})
        if u.path.endswith("/media_publish"):
            cid = body["creation_id"]
            if cid in published:
                return self._send({"error": {"message": "already published", "code": 100}}, 400)
            mid = str(next(ids))
            published[cid] = True
            import datetime
            media_list.append({"id": mid, "permalink": f"https://example.com/p/{mid}", "timestamp": datetime.datetime.utcnow().isoformat() + "Z", "caption": containers.get(cid, "")})
            if containers.get(cid) == "LOSTRESPONSE":
                return self._send({"error": {"message": "Service temporarily unavailable", "code": 2, "is_transient": True}}, 500)
            return self._send({"id": mid})
        if body.get("caption") == "FAIL":
            return self._send({"error": {"message": "Bad caption", "code": 100}}, 400)
        new_id = str(next(ids))
        if u.path.endswith("/media"):
            containers[new_id] = body.get("caption", "")
        self._send({"id": new_id, "post_id": f"555_{next(ids)}", "success": True})

PORT = int(sys.argv[1])
HTTPServer(("127.0.0.1", PORT), H).serve_forever()
