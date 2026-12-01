import { z } from "zod";

export const profilePreferencesSchema = z.object({
  display_name: z.string().trim().max(80),
  phone: z
    .string()
    .trim()
    .max(30)
    .regex(/^[+\d\s().-]*$/, "Use a valid contact number."),
  bio: z.string().trim().max(240),
});
export const ownProfileSchema = profilePreferencesSchema.extend({
  updated_at: z.string().nullable(),
});
export const notificationSchema = z.object({
  id: z.uuid(),
  kind: z.enum(["request", "account", "access", "community", "shuttle"]),
  title: z.string(),
  body: z.string(),
  path: z.string().refine((value) => {
    if (
      !value.startsWith("/") ||
      value.startsWith("//") ||
      /[\\\r\n%#]/.test(value)
    )
      return false;
    const url = new URL(value, "https://route.invalid");
    const allowed = [
      "/services/requests",
      "/office/requests",
      "/board/requests",
      "/services/team-requests",
      "/more/profile",
      "/developer/access",
      "/more/notifications",
      "/more/transport",
      "/driver/dispatch",
      "/services/bookings",
      "/services/visitors",
      "/services/participation",
      "/more/vehicles",
      "/more/permits",
      "/account",
      "/account/payments",
      "/office/finance",
      // Document download requests and decisions (migrations 092-093).
      "/office/documents",
      "/more/documents",
      // New carpool notifications for homeowners (migration 096).
      "/directory/transport",
      // Carpool history notices for admins (migration 108, formerly 099).
      "/office/review/carpools",
      // New visitor and delivery pass notices for Security (migration 112).
      "/security/gate",
      // New booking and payment proof notices for Office (migration 113).
      "/office/bookings",
    ];
    if (
      !allowed.includes(url.pathname) &&
      !/^\/explore\/[a-z][a-z-]{0,50}$/.test(url.pathname)
    )
      return false;
    return [...url.searchParams].every(([key, entry]) =>
      key === "record" || key === "notification"
        ? z.uuid().safeParse(entry).success
        : key === "module"
          ? ["booth-events", "workshops", "carpools"].includes(entry)
          : key === "unavailable" && entry === "1",
    );
  }, "Unsupported notification destination."),
  created_at: z.string(),
  read_at: z.string().nullable(),
});
// One notification with an unknown or unsafe link is skipped instead of
// failing the whole list, so the bell keeps working for the others.
const notificationRows = z.array(z.unknown()).transform((rows) =>
  rows.flatMap((row) => {
    const parsed = notificationSchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  }),
);
export const notificationsSchema = z.object({
  rows: notificationRows,
  total: z.number().int().nonnegative(),
  unread: z.number().int().nonnegative(),
});
export type AppNotification = z.infer<typeof notificationSchema>;
export type ProfilePreferences = z.infer<typeof profilePreferencesSchema>;
export function notificationGroup(
  item: AppNotification,
  now = new Date(),
): "New" | "Today" | "Earlier" {
  if (!item.read_at) return "New";
  return new Date(item.created_at).toDateString() === now.toDateString()
    ? "Today"
    : "Earlier";
}
export function relativeNotificationTime(value: string, now = Date.now()) {
  const elapsed = Math.max(0, now - new Date(value).getTime());
  if (!Number.isFinite(elapsed)) return "Date unavailable";
  const minutes = Math.floor(elapsed / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / 1440)}d`;
}
export const installDismissMs = 7 * 24 * 60 * 60 * 1000;
export function shouldSuggestInstall(
  visits: number,
  dismissedUntil: number,
  installed: boolean,
  now = Date.now(),
) {
  return !installed && visits >= 2 && dismissedUntil <= now;
}
