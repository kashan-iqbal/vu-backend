import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { routes } from "./routes";
import cookieParser from "cookie-parser";
import { errorHandler } from "../common/middlewares/errorHandler";
import { globalLimiter } from "../common/middlewares/rateLimit";
import { csrfGuard } from "../common/middlewares/csrf.middleware";
import { identifyUser } from "../common/middlewares/auth.middleware";
import { env } from '../config/env';

export function createApp() {
  const app = express();

  // Trust the first proxy hop so req.ip is the real client (needed for correct
  // rate-limiting and secure cookies behind a reverse proxy / load balancer).
  app.set("trust proxy", 1);

  // security + basics
  app.use(helmet());
  app.use(cors({
    // Outside production, also allow any localhost port — the Next.js
    // frontend (FRONTEND_URL) and the Expo web preview run on different
    // local ports (e.g. 3001 vs. 8099), and the latter has no fixed port.
    // Production stays locked to the single configured FRONTEND_URL.
    origin:
      env.NODE_ENV === "production"
        ? env.FRONTEND_URL
        : (origin, callback) => {
            if (!origin || origin === env.FRONTEND_URL || /^http:\/\/localhost:\d+$/.test(origin)) {
              callback(null, true);
            } else {
              callback(new Error("Not allowed by CORS"));
            }
          },
    credentials: true,
  }));
  app.use(express.json({ limit: "1mb" }));
  app.use(express.urlencoded({ extended: true }));

  // logs
  app.use(morgan("dev"));

  // robots.txt — keep crawlers off the API host entirely.
  //
  // WHY (measured 2026-12-11): the Search Console property is
  // `sc-domain:vuexamprep.com`, a DOMAIN property, so it covers EVERY subdomain
  // including this one. URL Inspection confirms Google has crawled
  // https://api.vuexamprep.com/ (last crawl 2026-07-09) and got a 404, and the
  // Northflank access log shows repeated `GET /robots.txt 404` from crawlers.
  //
  // That matters because crawl budget is this site's binding constraint: the
  // Crawl Stats report shows 13% of all Googlebot requests returning 404 and only
  // 14% of crawl going to discovery, while 1,319 handout part pages have never
  // been fetched at all. Every request Googlebot spends probing an API host is a
  // request not spent discovering a content page.
  //
  // Mounted BEFORE cookieParser/csrfGuard/identifyUser/globalLimiter on purpose:
  // a crawler fetching robots.txt should not touch auth middleware or consume the
  // shared rate-limit bucket. GET only; anything else falls through to the 404.
  app.get("/robots.txt", (_req, res) => {
    res.type("text/plain").send("User-agent: *\nDisallow: /\n");
  });

  // cookie
  app.use(cookieParser());

  // CSRF: must run AFTER cookieParser (it keys off the session cookie) and before
  // any route that mutates state. See csrf.middleware.ts for why the session
  // cookie being SameSite=None makes this necessary.
  app.use(csrfGuard);

  // Identify the caller (verified JWT → req.authUserId) so the limiter below can
  // bucket per user rather than per IP. Must run AFTER cookieParser and BEFORE
  // globalLimiter. Not a gate — authGuard still protects each route.
  app.use(identifyUser);

  // app-wide rate-limit backstop (health checks are exempt)
  app.use(globalLimiter);

  // routes
  app.use("/api/v1", routes);

  // error handling (last)
  app.use(errorHandler);


  return app;
}
