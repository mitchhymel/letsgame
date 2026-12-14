/** Where we keep reconnect tokens, so a refresh or a sleeping phone gets its seat back. */
export interface StoredSession {
  code: string;
  token: string;
}

function load(key: string): StoredSession | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null");
    return v && typeof v.code === "string" && typeof v.token === "string" ? v : null;
  } catch {
    return null;
  }
}

export const hostSession = {
  get: () => load("letsgame.host"),
  set: (s: StoredSession) => localStorage.setItem("letsgame.host", JSON.stringify(s)),
  clear: () => localStorage.removeItem("letsgame.host"),
};

export const playerSession = {
  get: () => load("letsgame.player"),
  set: (s: StoredSession) => localStorage.setItem("letsgame.player", JSON.stringify(s)),
  clear: () => localStorage.removeItem("letsgame.player"),
};

export const savedName = {
  get: () => localStorage.getItem("letsgame.name") ?? "",
  set: (n: string) => localStorage.setItem("letsgame.name", n),
};
