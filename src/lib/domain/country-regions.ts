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
