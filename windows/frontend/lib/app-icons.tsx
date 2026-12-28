/**
 * Post's app icons (Mail, Contacts, Calendar, Tasks & Notes, Calls, Clock, Drive, Packages, Booking): pictures in public/app-icons,
 * wrapped so they slot in wherever a Lucide icon component is used (className sets the size).
 */
import type { LucideIcon } from "lucide-react";
import { forwardRef } from "react";

function imageIcon(name: string, label: string): LucideIcon {
  const C = forwardRef<SVGSVGElement, { className?: string }>(function AppIcon({ className }, _ref) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={`/app-icons/${name}.png`} alt="" aria-hidden="true" draggable={false} className={className} style={{ objectFit: "contain" }} data-app-icon={label} />;
  });
  C.displayName = `${label}Icon`;
  return C as unknown as LucideIcon;
}

export const ContactsAppIcon = imageIcon("contacts", "Contacts");
export const CalendarAppIcon = imageIcon("calendar", "Calendar");
export const NotesAppIcon = imageIcon("notes", "TasksNotes");
export const CallsAppIcon = imageIcon("calls", "Calls");
export const ClockAppIcon = imageIcon("clock", "Clock");
export const DriveAppIcon = imageIcon("drive", "Drive");
export const PackagesAppIcon = imageIcon("packages", "Packages");
export const MailAppIcon = imageIcon("mail", "Mail");
export const BookingAppIcon = imageIcon("booking", "Booking");
export const SettingsAppIcon = imageIcon("settings", "Settings");
export const MessagesAppIcon = imageIcon("messages", "Messages");

/** True for the picture icons (they bring their own colours, so no tinted circle behind them). */
export function isAppPicture(icon: unknown): boolean {
  return [ContactsAppIcon, CalendarAppIcon, NotesAppIcon, CallsAppIcon, ClockAppIcon, DriveAppIcon, PackagesAppIcon, MailAppIcon, BookingAppIcon, SettingsAppIcon, MessagesAppIcon].includes(icon as LucideIcon);
}
