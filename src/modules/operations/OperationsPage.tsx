import { useSearchParams } from "react-router-dom";
import { DayNotices } from "./DayNotices";
import { MapView } from "./MapView";
import { SchedulingBoard } from "./SchedulingBoard";

/** Operations: the week board (O2), the day map (O3, ?view=map) or day notices (O5, ?view=notices). */
export function OperationsPage() {
  const [params] = useSearchParams();
  const view = params.get("view");
  return view === "map" ? <MapView /> : view === "notices" ? <DayNotices /> : <SchedulingBoard />;
}
