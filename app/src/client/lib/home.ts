import { useMe } from "./api";

type Place = { to: string; label: string };

const SLICER: Place = { to: "/slicer", label: "Slicer" };

/**
 * Where the plate screens lead back to. Admins: the Plates list and All prints. Makers reach neither,
 * so both are their Slicer page.
 */
export function useHomes(): { admin: boolean; plates: Place; prints: Place } {
  const admin = useMe().data?.role === "admin";
  return admin ? { admin, plates: { to: "/plates", label: "Plates" }, prints: { to: "/prints", label: "All prints" } } : { admin, plates: SLICER, prints: SLICER };
}
