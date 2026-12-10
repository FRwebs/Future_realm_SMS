import { describe, expect, it } from "vitest";

import { apiBreaches } from "../../backend/src/modules/infra-extras/infra-extras.service";

const requests = (total: number, failed: number, durationMs = 100) => Array.from({ length: total }, (_, index) => ({ status: index < failed ? 500 : 200, durationMs }));

describe("monitoring thresholds that tell somebody", () => {
  it("stays quiet when healthy or when too little was measured", () => {
    expect(apiBreaches(requests(200, 0))).toEqual([]);
    expect(apiBreaches(requests(5, 5))).toEqual([]);
  });

  it("raises uptime and response time at the printed levels", () => {
    expect(apiBreaches(requests(500, 4)).map((b) => [b.metric, b.level])).toEqual([["uptime", "WARNING"]]);
    expect(apiBreaches(requests(100, 3)).map((b) => [b.metric, b.level])).toEqual([["uptime", "CRITICAL"]]);
    expect(apiBreaches(requests(50, 0, 3500)).map((b) => [b.metric, b.level])).toEqual([["response", "CRITICAL"]]);
  });
});
