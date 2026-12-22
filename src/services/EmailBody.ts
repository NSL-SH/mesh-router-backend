import express from "express";

/**
 * JSON body of POST .../email/send.
 *
 * A mail with attachments is far over express.json()'s default limit (100 kB). Only
 * this route takes more, and only once the caller is authenticated: the app-wide parser
 * skips it, and the route runs emailBody after its authentication.
 */
export const EMAIL_BODY_LIMIT = "15mb"; // the gateway's 10 MB message, base64 encoded

export const emailBody: express.RequestHandler = express.json({ limit: EMAIL_BODY_LIMIT });

/** The app-wide JSON parser: every route except email sending. */
export function jsonExceptEmail(): express.RequestHandler {
  const json = express.json();
  return (req, res, next) =>
    req.method === "POST" && /\/email\/send\/?$/i.test(req.path) ? next() : json(req, res, next);
}
