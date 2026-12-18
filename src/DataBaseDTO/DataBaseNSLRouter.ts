export const NSL_ROUTER_COLLECTION = "nsl-router";

/** What the nameserver answers for a user's names (mesh-router-nameserver architecture §4.3). */
export type DnsForce = "auto" | "gateway" | "direct";

/**
 * Nameserver settings for a user (DnsZones.ts). Absent = dormant, auto.
 */
export interface NSLRouterDns {
    // written by the backend: the parent zone delegates <user>.<zone> to our nameservers
    // (seen by public resolvers); absent = dormant (zone served, asked by nobody)
    live?: boolean;
    // ISO time the zone went live (absent on zones that went live before backend 2.0.62):
    // the gateways' fallback-certificate grace counts from it
    liveSince?: string;
    // whole user: auto = answer rule, gateway = always the gateway, direct = box IP (admin)
    force?: DnsForce;
    // per host label ("immich" for immich.<user>.<zone>), overrides `force`
    hostForce?: Record<string, "gateway" | "direct">;
    // the box's Let's Encrypt account URIs, reported by the box (PUT /dns/v1/caa): the zone's
    // CAA lets only these accounts obtain certificates for the user's names
    caaAccounts?: string[];
}

/**
 * Mail forwarding of <domainName>@<serverDomain> (UserMail.ts, doc/USER_MAIL.md phase 1).
 * Absent = off.
 */
export interface NSLRouterMail {
    // the external address mail is forwarded to
    target: string;
    // pending until the link sent to `target` is clicked
    state: "pending" | "active";
    // sha256 of the confirmation token, and when it stops being accepted (pending only)
    confirmHash?: string;
    confirmExpires?: string;
    updatedAt?: string;
}

export interface NSLRouterData {
    serverDomain: string;
    domainName: string;
    publicKey: string;

    // uid of the person who owns this document (a 2.x dashboard account; nothing writes it since 3.0.0). The document id is an opaque
    // owner id (`<uid>@yundera.com` for Yundera, one per box with multi-PCS), never a
    // uid itself — read it through ownerUidOf() (services/DomainOwner.ts).
    ownerUid?: string;

    // The owner's email, served to the box by GET /user/email (APP_EMAIL). Copied from
    // the owner's 2.x Firebase account by `mesh-cli backfill-email` (removed in 3.0.0).
    // Absent for key owners (their box asks the email at install) and
    // for an operator's ids (the operator gives its boxes their email).
    email?: string;

    // Target port where Caddy listens for incoming traffic (default: 443)
    targetPort?: number;

    // Last route registration timestamp (ISO format) - updated on POST /routes
    // Also used as online status indicator (replaces deprecated lastSeenOnline)
    lastRouteRegistration?: string;

    // Nameserver settings (mesh-router-nameserver); absent on most users
    dns?: NSLRouterDns;

    // Mail forwarding; absent = off
    mail?: NSLRouterMail;

    // "owner-api": claimed with an owner key (OwnerAPI.ts), the id is random (OwnerAPI.ts newOwnerId);
    // absent: created by the dashboard / an operator
    claimedVia?: "owner-api";

    //meta
    id?: string;
    createdate?: string;
    createdby?: string;
    lastupdate?: string;
    updatedby?: string;
}