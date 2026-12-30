"""LiveKit Token 签发服务（内网前端使用）。

前端不再持有 API Secret，改为向本服务请求 token：

    GET /token?room=<房间名>&identity=<昵称>
    -> {"token": "...", "room": "...", "identity": "..."}

启动：
    .venv/bin/python examples/ctyun/token_server.py

配置项（环境变量或 .env）：
    LIVEKIT_API_KEY / LIVEKIT_API_SECRET   签发用的密钥，默认 devkey/secret
    TOKEN_SERVER_PORT                      监听端口，默认 8090
    TOKEN_SERVER_ALLOW_ORIGIN              CORS 允许来源，默认 *
    TOKEN_TTL_HOURS                        token 有效期，默认 1 小时
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from datetime import timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from dotenv import load_dotenv
from livekit import api

load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))

API_KEY = os.getenv("LIVEKIT_API_KEY", "devkey")
API_SECRET = os.getenv("LIVEKIT_API_SECRET", "secret")
PORT = int(os.getenv("TOKEN_SERVER_PORT", "8090"))
ALLOW_ORIGIN = os.getenv("TOKEN_SERVER_ALLOW_ORIGIN", "*")
TTL_HOURS = float(os.getenv("TOKEN_TTL_HOURS", "1"))

LIVEKIT_URL = os.getenv("LIVEKIT_URL", "ws://localhost:7880")
LIVEKIT_HTTP_URL = LIVEKIT_URL.replace("wss://", "https://").replace("ws://", "http://")

# 房间名 / 昵称允许：中英文、数字、下划线、点、短横线，长度 1-64
_NAME_RE = re.compile(r"^[\w一-龥.\-]{1,64}$")


async def _list_rooms() -> list[dict]:
    async with api.LiveKitAPI(
        url=LIVEKIT_HTTP_URL, api_key=API_KEY, api_secret=API_SECRET
    ) as lk:
        resp = await lk.room.list_rooms(api.ListRoomsRequest())
        return [
            {
                "name": r.name,
                "sid": r.sid,
                "num_participants": r.num_participants,
                "num_publishers": r.num_publishers,
                "creation_time": r.creation_time,
                "metadata": r.metadata,
            }
            for r in resp.rooms
        ]


def make_token(room: str, identity: str) -> str:
    return (
        api.AccessToken(API_KEY, API_SECRET)
        .with_identity(identity)
        .with_name(identity)
        .with_grants(
            api.VideoGrants(
                room_join=True,
                room=room,
                can_publish=True,
                can_subscribe=True,
                can_publish_data=True,
            )
        )
        .with_ttl(timedelta(hours=TTL_HOURS))
        .to_jwt()
    )


class Handler(BaseHTTPRequestHandler):
    server_version = "ctyun-token/1.0"

    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", ALLOW_ORIGIN)
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)

        if parsed.path in ("/healthz", "/"):
            self._json(200, {"ok": True})
            return

        if parsed.path == "/rooms":
            try:
                rooms = asyncio.run(_list_rooms())
            except Exception as exc:  # noqa: BLE001
                self._json(502, {"error": f"查询房间失败: {exc}"})
                return
            rooms.sort(key=lambda r: r.get("creation_time", 0), reverse=True)
            self._json(200, {"rooms": rooms})
            return

        if parsed.path != "/token":
            self._json(404, {"error": "not found"})
            return

        qs = parse_qs(parsed.query)
        room = (qs.get("room") or [""])[0].strip()
        identity = (qs.get("identity") or [""])[0].strip()

        if not _NAME_RE.match(room):
            self._json(400, {"error": "room 参数不合法（1-64 位，仅限中英文、数字、_ . -）"})
            return
        if not _NAME_RE.match(identity):
            self._json(400, {"error": "identity 参数不合法（1-64 位，仅限中英文、数字、_ . -）"})
            return

        try:
            token = make_token(room, identity)
        except Exception as exc:  # noqa: BLE001
            self._json(500, {"error": f"签发失败: {exc}"})
            return

        self._json(200, {"token": token, "room": room, "identity": identity})

    def log_message(self, fmt: str, *args) -> None:
        print(f"[token] {self.address_string()} - {fmt % args}")


def main() -> None:
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(f"Token 服务已启动: http://0.0.0.0:{PORT}/token")
    print(f"  API Key: {API_KEY[:4]}***  TTL: {TTL_HOURS}h  CORS: {ALLOW_ORIGIN}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已停止")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
