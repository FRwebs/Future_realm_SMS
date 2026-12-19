import { BadRequestException } from "@nestjs/common";

import { lgasFor } from "../../../../src/lib/onboarding/nigeria-lgas";

/**
 * An LGA is the unit a ministry return is filed against, so where the country has a list the answer must be on it, and under
 * the state it was chosen for: "Ikeja" cannot sit under Kano, and "ikeja lga" is not a third spelling. Countries with no list
 * of their own keep free text.
 */
export function assertLga(country: string | null | undefined, state: string | null | undefined, lga: string | null | undefined) {
  if (!lga) return;
  const list = lgasFor(country?.trim() || "Nigeria", state?.trim() ?? "");
  if (list.length && !list.includes(lga)) {
    throw new BadRequestException(`${lga} is not a local government area of ${state}. Choose one from the list.`);
  }
}
