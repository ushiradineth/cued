export type Platform = "youtube" | "tiktok" | "instagram";
export type Options = {
  privacy?: string;
  madeForKids?: boolean;
  comments?: boolean;
  duet?: boolean;
  stitch?: boolean;
  shareToFeed?: boolean;
  consent?: boolean;
  discloseCommercial?: boolean;
  brandOrganic?: boolean;
  brandContent?: boolean;
};
type AccountIdentity = {
  id: string;
  accessToken: string;
  scopes: string[];
  name?: string;
};
export type RefreshableAccount = AccountIdentity & {
  expiresAt: number;
  refreshToken?: string;
  instagram?: never;
};
export type InstagramAccount = AccountIdentity & {
  expiresAt: number | null;
  refreshToken?: never;
  instagram: { appId: string; configId: string; businessId: string };
};
export type Account = RefreshableAccount | InstagramAccount;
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
    public readonly reason?: "tiktok_reconnect" | "tiktok_post_unavailable",
  ) {
    super(message);
    this.name = "PlatformError";
  }
}
