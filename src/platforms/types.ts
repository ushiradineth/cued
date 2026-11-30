export type Platform = "youtube" | "tiktok" | "instagram";
export type Options = {
  privacy?: string;
  madeForKids?: boolean;
  comments?: boolean;
  duet?: boolean;
  stitch?: boolean;
  shareToFeed?: boolean;
  consent?: boolean;
};
export type Account = {
  id: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scopes: string[];
  name?: string;
};
export type Delivery = {
  title: string;
  caption: string;
  options: Options;
  path: string;
  size: number;
  duration: number;
  account: Account;
  ref: string | null;
  mediaUrl: () => string;
  saveRef: (ref: string) => void;
};
export type Outcome = {
  state: "published" | "processing" | "needs_check" | "manual";
  ref?: string;
  url?: string;
  note?: string;
  delayMs?: number;
};

export interface Adapter {
  send(d: Delivery): Promise<Outcome>;
  check(d: Delivery): Promise<Outcome>;
}

export class PlatformError extends Error {
  constructor(
    message: string,
    public readonly disposition: "retry" | "failed" | "needs_check" = "failed",
    public readonly delayMs?: number,
  ) {
    super(message);
    this.name = "PlatformError";
  }
}
