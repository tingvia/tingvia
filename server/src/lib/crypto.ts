// 去掉易混淆字符（0/O、1/I/L）的 Crockford 风格字母表
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function newId(): string {
  return Bun.randomUUIDv7();
}

export function randomToken(bytes = 32): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Buffer.from(buf).toString("base64url");
}

/** 邀请码，如 K7Q2-9XZM-4HTP（约 60 bit 熵） */
export function inviteCode(groups = 3, size = 4): string {
  const buf = crypto.getRandomValues(new Uint8Array(groups * size));
  let out = "";
  for (let i = 0; i < buf.length; i++) {
    if (i > 0 && i % size === 0) out += "-";
    out += CODE_ALPHABET[buf[i]! % CODE_ALPHABET.length];
  }
  return out;
}

export function normalizeCode(code: string): string {
  const raw = code.toUpperCase().replace(/[^0-9A-Z]/g, "");
  return raw.match(/.{1,4}/g)?.join("-") ?? "";
}

export function sha256(value: string): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}
