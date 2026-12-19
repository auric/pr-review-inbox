import { createHmac } from "node:crypto";

export const sign = (text: string, secret: string) => createHmac("sha256", secret).update(text).digest("hex");
