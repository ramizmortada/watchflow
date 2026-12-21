export interface FacetOption {
  value: string;
  label: string;
}

export const TMDB_LANGUAGE_OPTIONS: FacetOption[] = [
  { value: "ar", label: "Arabic" },
  { value: "en", label: "English" },
  { value: "fr", label: "French" },
  { value: "es", label: "Spanish" },
  { value: "tr", label: "Turkish" },
  { value: "ko", label: "Korean" },
  { value: "ja", label: "Japanese" },
  { value: "hi", label: "Hindi" },
  { value: "de", label: "German" },
  { value: "it", label: "Italian" },
  { value: "fa", label: "Persian" },
  { value: "zh", label: "Chinese" },
  { value: "ru", label: "Russian" },
  { value: "pt", label: "Portuguese" },
  { value: "sv", label: "Swedish" },
  { value: "da", label: "Danish" },
  { value: "no", label: "Norwegian" },
  { value: "nl", label: "Dutch" },
  { value: "pl", label: "Polish" },
  { value: "cs", label: "Czech" },
  { value: "el", label: "Greek" },
  { value: "he", label: "Hebrew" },
  { value: "th", label: "Thai" },
  { value: "id", label: "Indonesian" },
  { value: "ms", label: "Malay" },
  { value: "uk", label: "Ukrainian" },
  { value: "ro", label: "Romanian" },
  { value: "hu", label: "Hungarian" },
  { value: "fi", label: "Finnish" },
  { value: "ta", label: "Tamil" },
  { value: "te", label: "Telugu" },
  { value: "ml", label: "Malayalam" },
  { value: "bn", label: "Bengali" },
  { value: "ur", label: "Urdu" },
  { value: "vi", label: "Vietnamese" },
  { value: "fil", label: "Filipino" },
];

export const TMDB_COUNTRY_OPTIONS: FacetOption[] = [
  { value: "EG", label: "Egypt" },
  { value: "SA", label: "Saudi Arabia" },
  { value: "AE", label: "UAE" },
  { value: "LB", label: "Lebanon" },
  { value: "SY", label: "Syria" },
  { value: "JO", label: "Jordan" },
  { value: "MA", label: "Morocco" },
  { value: "TN", label: "Tunisia" },
  { value: "KW", label: "Kuwait" },
  { value: "QA", label: "Qatar" },
  { value: "BH", label: "Bahrain" },
  { value: "OM", label: "Oman" },
  { value: "IQ", label: "Iraq" },
  { value: "YE", label: "Yemen" },
  { value: "PS", label: "Palestine" },
  { value: "SD", label: "Sudan" },
  { value: "DZ", label: "Algeria" },
  { value: "LY", label: "Libya" },
  { value: "US", label: "United States" },
  { value: "GB", label: "United Kingdom" },
  { value: "FR", label: "France" },
  { value: "KR", label: "South Korea" },
  { value: "JP", label: "Japan" },
  { value: "TR", label: "Turkey" },
  { value: "IN", label: "India" },
  { value: "DE", label: "Germany" },
  { value: "ES", label: "Spain" },
  { value: "IT", label: "Italy" },
  { value: "CN", label: "China" },
  { value: "HK", label: "Hong Kong" },
  { value: "TW", label: "Taiwan" },
  { value: "RU", label: "Russia" },
  { value: "CA", label: "Canada" },
  { value: "AU", label: "Australia" },
  { value: "NZ", label: "New Zealand" },
  { value: "MX", label: "Mexico" },
  { value: "BR", label: "Brazil" },
  { value: "AR", label: "Argentina" },
  { value: "CO", label: "Colombia" },
  { value: "SE", label: "Sweden" },
  { value: "NO", label: "Norway" },
  { value: "DK", label: "Denmark" },
  { value: "FI", label: "Finland" },
  { value: "NL", label: "Netherlands" },
  { value: "BE", label: "Belgium" },
  { value: "CH", label: "Switzerland" },
  { value: "AT", label: "Austria" },
  { value: "PL", label: "Poland" },
  { value: "CZ", label: "Czech Republic" },
  { value: "GR", label: "Greece" },
  { value: "IE", label: "Ireland" },
  { value: "PT", label: "Portugal" },
  { value: "IR", label: "Iran" },
  { value: "IL", label: "Israel" },
  { value: "TH", label: "Thailand" },
  { value: "ID", label: "Indonesia" },
  { value: "MY", label: "Malaysia" },
  { value: "PH", label: "Philippines" },
  { value: "VN", label: "Vietnam" },
  { value: "PK", label: "Pakistan" },
  { value: "BD", label: "Bangladesh" },
  { value: "ZA", label: "South Africa" },
  { value: "NG", label: "Nigeria" },
  { value: "KE", label: "Kenya" },
];

const languageLabels = new Map(
  TMDB_LANGUAGE_OPTIONS.map((o) => [o.value.toLowerCase(), o.label]),
);
const countryLabels = new Map(
  TMDB_COUNTRY_OPTIONS.map((o) => [o.value.toUpperCase(), o.label]),
);

export function languageLabel(code: string): string {
  if (!code) return code;
  const found = languageLabels.get(code.toLowerCase());
  if (found) return found;
  try {
    const dn = new Intl.DisplayNames(["en"], { type: "language" });
    return dn.of(code) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

export function countryLabel(code: string): string {
  if (!code) return code;
  const found = countryLabels.get(code.toUpperCase());
  if (found) return found;
  try {
    const dn = new Intl.DisplayNames(["en"], { type: "region" });
    return dn.of(code.toUpperCase()) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}
