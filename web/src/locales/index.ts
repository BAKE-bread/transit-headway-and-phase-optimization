import zhCN from "./zh-CN.json";

type Nested = { [k: string]: string | Nested };

function lookup(obj: Nested, path: string): string {
  const parts = path.split(".");
  let cur: string | Nested | undefined = obj;
  for (const p of parts) {
    if (cur && typeof cur === "object" && p in cur) {
      cur = cur[p];
    } else {
      return path;
    }
  }
  return typeof cur === "string" ? cur : path;
}

export function t(key: string): string {
  return lookup(zhCN as unknown as Nested, key);
}
