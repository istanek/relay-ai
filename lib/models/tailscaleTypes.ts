/** The UI receives connection metadata only, never raw Tailscale status or account information. */
export type TailscalePeer = {
  id: string;
  name: string;
  dnsName: string;
  addresses: string[];
  /** Connected to Tailscale's control plane; this does not test the model server. */
  online: boolean | null;
};

export type TailscaleStatus = {
  state: "connected" | "stopped" | "needs_login" | "not_installed" | "unavailable";
  message: string;
  self?: { name: string; addresses: string[] };
  peers: TailscalePeer[];
  peersTruncated?: true;
};
