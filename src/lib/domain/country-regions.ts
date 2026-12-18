/**
 * What a school's country decides on its profile: the regions it can be in and the bodies that regulate it. One list for the form that
 * offers them and the server that refuses a mismatch, so a Ghanaian school is never asked for a Nigerian state.
 */
export const COUNTRIES = ["Nigeria", "Ghana", "Kenya", "South Africa", "Rwanda", "United Kingdom"] as const;

export const REGIONS: Record<string, string[]> = {
  Nigeria: [
    "Abia", "Adamawa", "Akwa Ibom", "Anambra", "Bauchi", "Bayelsa", "Benue", "Borno", "Cross River", "Delta", "Ebonyi", "Edo", "Ekiti", "Enugu",
    "Federal Capital Territory", "Gombe", "Imo", "Jigawa", "Kaduna", "Kano", "Katsina", "Kebbi", "Kogi", "Kwara", "Lagos", "Nasarawa", "Niger",
    "Ogun", "Ondo", "Osun", "Oyo", "Plateau", "Rivers", "Sokoto", "Taraba", "Yobe", "Zamfara",
  ],
  Ghana: ["Ahafo", "Ashanti", "Bono", "Bono East", "Central", "Eastern", "Greater Accra", "North East", "Northern", "Oti", "Savannah", "Upper East", "Upper West", "Volta", "Western", "Western North"],
  Kenya: [
    "Baringo", "Bomet", "Bungoma", "Busia", "Elgeyo-Marakwet", "Embu", "Garissa", "Homa Bay", "Isiolo", "Kajiado", "Kakamega", "Kericho", "Kiambu", "Kilifi",
    "Kirinyaga", "Kisii", "Kisumu", "Kitui", "Kwale", "Laikipia", "Lamu", "Machakos", "Makueni", "Mandera", "Marsabit", "Meru", "Migori", "Mombasa", "Murang'a",
    "Nairobi", "Nakuru", "Nandi", "Narok", "Nyamira", "Nyandarua", "Nyeri", "Samburu", "Siaya", "Taita-Taveta", "Tana River", "Tharaka-Nithi", "Trans Nzoia",
    "Turkana", "Uasin Gishu", "Vihiga", "Wajir", "West Pokot",
  ],
  "South Africa": ["Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "North West", "Northern Cape", "Western Cape"],
  Rwanda: ["Eastern", "Kigali", "Northern", "Southern", "Western"],
  "United Kingdom": ["England", "Northern Ireland", "Scotland", "Wales"],
};

export const AUTHORITIES: Record<string, string[]> = {
  Nigeria: ["FCT Secondary Education Board", "State Ministry of Education", "Federal Ministry of Education"],
  Ghana: ["Ghana Education Service", "Ministry of Education", "National Schools Inspectorate Authority"],
  Kenya: ["Ministry of Education", "County Director of Education", "Quality Assurance and Standards Directorate"],
  "South Africa": ["Department of Basic Education", "Provincial Education Department", "Umalusi"],
  Rwanda: ["Ministry of Education", "Rwanda Education Board"],
  "United Kingdom": ["Department for Education", "Ofsted", "Independent Schools Inspectorate"],
};

/** The refusal for a region or regulator that belongs to another country; null when it fits, or when the country is not one we hold lists for. */
export function countryFitProblem(country: string, region: string | null | undefined, authority: string | null | undefined): string | null {
  const regions = REGIONS[country];
  const authorities = AUTHORITIES[country];
  if (regions && region && !regions.includes(region)) return `“${region}” is not a ${country === "United Kingdom" ? "nation" : "state or region"} of ${country}. Choose one from the list for ${country}.`;
  // In Nigeria the FCT board regulates the Federal Capital Territory and the state ministries regulate the states: a pair that crosses is a mistake.
  if (country === "Nigeria" && region && authority) {
    const inFct = region === "Federal Capital Territory";
    if (authority === "FCT Secondary Education Board" && !inFct) return `The FCT Secondary Education Board regulates schools in the Federal Capital Territory, not in ${region}. Choose the State Ministry of Education, or change the state.`;
    if (authority === "State Ministry of Education" && inFct) return "The Federal Capital Territory is regulated by the FCT Secondary Education Board, not a State Ministry of Education.";
  }
  if (authorities && authority && !authorities.includes(authority)) return `“${authority}” does not regulate schools in ${country}. Choose one from the list for ${country}.`;
  return null;
}

/**
 * What a school's registration number must look like where it is registered.
 *
 * The format is configuration, not a constant: it is recorded per country in Country Settings beside
 * the phone pattern. Where nobody has recorded one, any text is kept — a registration format invented
 * from memory would refuse real certificates, which is worse than asking no question at all. What is
 * always said, when the country's registering body is known, is which body's number is being asked for.
 */
export type RegistrationRule = {
  /** A regular expression source from Country Settings. Unset, nothing is refused. */
  pattern?: string | null;
  /** An example in the country's own format, for the words of the refusal. */
  example?: string | null;
  /** Who issues it there, e.g. "Corporate Affairs Commission". */
  authority?: string | null;
  country?: string | null;
};

/** In words the person typing can act on, or null when it fits or no format is recorded for the country. */
export function registrationProblem(value: string | null | undefined, rule: RegistrationRule = {}): string | null {
  const raw = String(value ?? "").trim();
  if (!raw || !rule.pattern) return null;
  let pattern: RegExp;
  try {
    pattern = new RegExp(rule.pattern);
  } catch {
    // A pattern somebody typed wrongly into Country Settings must not stop a school saving its own profile.
    return null;
  }
  if (pattern.test(raw)) return null;
  const who = rule.authority ? `the ${rule.authority}` : `the registering body in ${rule.country ?? "this country"}`;
  return `That is not how ${who} writes a registration number${rule.example ? `. One looks like ${rule.example}` : ""}.`;
}
