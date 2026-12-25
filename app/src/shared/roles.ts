import type { Role } from "./api";

/** Admins run everything. */
export const isAdmin = (role: Role | undefined | null): boolean => role === "admin";

/** Makers and admins get the Slicer: they build, slice and send their own plates without review. */
export const canSlice = (role: Role | undefined | null): boolean => role === "admin" || role === "maker";
