import { Injectable, Logger, OnApplicationBootstrap } from "@nestjs/common";

import { refreshStoredResults } from "./sync";

/**
 * A little after the API starts, brings the saved result figures of every school's running term in line with the current rule (see
 * `refreshStoredResults`). It changes figures only, runs in the background and never stops the API from serving; set RESULTS_REFRESH=off
 * to skip it.
 */
@Injectable()
export class StoredFiguresRefresh implements OnApplicationBootstrap {
  private readonly log = new Logger("StoredFigures");

  onApplicationBootstrap() {
    if (process.env.RESULTS_REFRESH === "off") return;
    const timer = setTimeout(() => {
      refreshStoredResults()
        .then((moved) => { if (moved) this.log.log(`${moved} saved result figure${moved === 1 ? "" : "s"} brought in line with the current rule`); })
        .catch((error) => this.log.warn(error instanceof Error ? error.message : "Saved result figures could not be refreshed"));
    }, 8_000);
    timer.unref?.();
  }
}
