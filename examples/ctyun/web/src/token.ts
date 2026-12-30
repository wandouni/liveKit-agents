import { TOKEN_SERVER } from "./config";

export interface TokenRequest {
  tokenServer: string;
  room: string;
  identity: string;
}

export interface RoomInfo {
  name: string;
  sid: string;
  num_participants: number;
  num_publishers: number;
  creation_time: number;
  metadata: string;
}

/** 由 token 地址推导同服务的房间列表地址 */
function roomsUrl(tokenServer: string): URL {
  const u = new URL(tokenServer, window.location.origin);
  u.pathname = u.pathname.replace(/\/token\/?$/, "/rooms");
  u.search = "";
  return u;
}

/**
 * 向后端 token 服务请求访问令牌。
 * 前端不持有 API Secret。
 */
export async function fetchAccessToken({
  tokenServer,
  room,
  identity,
}: TokenRequest): Promise<string> {
  let url: URL;
  try {
    url = new URL(tokenServer, window.location.origin);
  } catch {
    throw new Error(`Token 服务地址不合法: ${tokenServer}`);
  }
  url.searchParams.set("room", room);
  url.searchParams.set("identity", identity);

  let res: Response;
  try {
    res = await fetch(url.toString(), { method: "GET" });
  } catch {
    throw new Error(`无法连接 Token 服务（${url.origin}），检查服务是否启动。`);
  }

  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Token 服务返回 ${res.status}: ${body.slice(0, 200)}`);
  }

  const data = (await res.json()) as { token?: string };
  if (!data.token) {
    throw new Error("Token 服务返回内容缺少 token 字段");
  }
  return data.token;
}

/** 查询全部已创建的房间 */
export async function fetchRooms(tokenServer: string = TOKEN_SERVER): Promise<RoomInfo[]> {
  const url = roomsUrl(tokenServer);
  let res: Response;
  try {
    res = await fetch(url.toString(), { method: "GET" });
  } catch {
    throw new Error(`无法连接 Token 服务（${url.origin}），检查服务是否启动。`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`房间列表请求失败 ${res.status}: ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as { rooms?: RoomInfo[] };
  return data.rooms ?? [];
}
