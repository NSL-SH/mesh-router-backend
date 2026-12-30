import cors from "cors";
import cron from "node-cron";
import express from "express";

import {initializeCA} from "./services/CertificateAuthority.js";
import {jsonExceptEmail} from "./services/EmailBody.js";
import {routerAPI} from "./services/RouterAPI.js";
import {runCleanup} from "./services/DomainCleanup.js";
import {getCleanupCronSchedule} from "./configuration/config.js";
import {startDnsReconciler} from "./services/DnsZones.js";
import {startDnsHealthWatch} from "./services/DnsHealth.js";
import {startGuardLists} from "./services/Guard.js";
import {checkStoreConfig} from "./store/NslRouterStore.js";

import 'dotenv/config';

const expressApp = express();
expressApp.use(jsonExceptEmail());
expressApp.use(cors());

const port = 8192;
// no MongoDB, or a 2.x STORE=firestore left in the env: stop the start
checkStoreConfig();

expressApp.listen(port, async () => {
    await initializeCA();
    routerAPI(expressApp);

    // Schedule domain cleanup cron job
    const cronSchedule = getCleanupCronSchedule();
    cron.schedule(cronSchedule, async () => {
        console.log('Running scheduled domain cleanup...');
        try {
            const result = await runCleanup();
            console.log(`Scheduled cleanup complete: ${result.releasedCount} domains released (${result.unused.length} never used), ${result.countdownStarted} countdown(s) started`);
        } catch (error) {
            console.error('Scheduled domain cleanup failed:', error);
        }
    });
    console.log(`Domain cleanup scheduled: ${cronSchedule}`);

    // Nameserver hidden primary (off unless PDNS_API_URL and DNS_IP_ZONE are set)
    startDnsReconciler();
    // nameserver health in the background: re-NOTIFY a secondary that fell behind
    startDnsHealthWatch();
    // public IP lists merged into the boxes' fleet ban list (Guard.ts)
    startGuardLists();

    console.log('Listening on ' + port);
});
