import type { SupabaseClient } from "@supabase/supabase-js";
import { orsDriveTimes } from "../route/ors";
import { nominatimLocator } from "./nominatim";
import type { GeoBackend } from "./types";

/**
 * Live lookups: Nominatim finds the address, the position is saved on
 * `properties`. Drive times come from OpenRouteService when a key is given,
 * otherwise from the straight-line estimate.
 */
export function supabaseGeo(sb: SupabaseClient, locate = nominatimLocator(), driveTimes = orsDriveTimes(undefined)): GeoBackend {
  return {
    locate,
    driveTimes,
    async save(propertyId, point) {
      const { error } = await sb.from("properties").update({ latitude: point.lat, longitude: point.lng }).eq("id", propertyId);
      if (error) throw new Error(error.message);
    },
  };
}
