import type { ReactNode } from "react";

export interface IconProps {
  size?: number;
  title?: string;
}

/** All glyphs share the same 24-unit canvas and rounded pen stroke. */
function Glyph({ size, title, children }: IconProps & { children: ReactNode }) {
  return (
    <svg className="icon" style={size === undefined ? undefined : { width: size, height: size }} viewBox="0 0 24 24"
      focusable="false" role={title === undefined ? undefined : "img"}
      aria-label={title} aria-hidden={title === undefined ? true : undefined}>
      {title !== undefined && <title>{title}</title>}
      {children}
    </svg>
  );
}

export function OutlineIcon(props: IconProps) {
  return <Glyph {...props}><path d="M10.5 5H18a2 2 0 0 1 2 2v12a1 1 0 0 1-1 1h-8.5zM10.5 7H5.5A1.5 1.5 0 0 0 4 8.5v8A1.5 1.5 0 0 0 5.5 18h5M6.5 10.5h1.5m-1.5 3h1.5M13.5 9h3.5m-3.5 3.5h3.5m-3.5 3.5h2"/></Glyph>;
}

export function CoachIcon(props: IconProps) {
  return <Glyph {...props}><rect x="3.5" y="5" width="17" height="14" rx="3.5"/><path d="M14.5 5v14"/></Glyph>;
}

export function RehearseIcon(props: IconProps) {
  return <Glyph {...props}><path d="M12.5 10.5V6.75a3.25 3.25 0 0 0-6.5 0v5a3.25 3.25 0 0 0 6.5 0v-1.25M3.5 11.5v.5a5.75 5.75 0 0 0 9 4.75M9.25 18v3m-3 0h6M16 10l5 3.5-5 3.5z"/></Glyph>;
}

export function MicIcon(props: IconProps) {
  return <Glyph {...props}><rect x="9" y="3.5" width="6" height="10.5" rx="3"/><path d="M6 11.5a6 6 0 0 0 12 0M12 17.5V20.5"/></Glyph>;
}

export function MicOffIcon(props: IconProps) {
  return <Glyph {...props}><path d="M8.5 8V6.5a3.5 3.5 0 0 1 7 0v5.2M8.5 12v.5a3.5 3.5 0 0 0 5.6 2.8M5 11.5v1a7 7 0 0 0 11.5 5.4M19 11.5v1c0 .7-.1 1.4-.3 2M12 19.5V21m-3 0h6M3.5 3.5l17 17"/></Glyph>;
}

export function PauseIcon(props: IconProps) {
  return <Glyph {...props}><rect x="5.75" y="4.5" width="4" height="15" rx="1.3"/><rect x="14.25" y="4.5" width="4" height="15" rx="1.3"/></Glyph>;
}

export function FinishIcon(props: IconProps) {
  return <Glyph {...props}><circle cx="12" cy="12" r="8.75"/><path d="m7.75 12 2.8 2.9 5.8-6"/></Glyph>;
}

export function HintIcon(props: IconProps) {
  return <Glyph {...props}><path d="m5.5 12.5 8.4-8.4a1.5 1.5 0 0 1 2.1 0l4 4a1.5 1.5 0 0 1 0 2.1l-8.4 8.4zM7.1 14.1 3.8 17.4l3.5 3.5 3.3-3.3M11.5 6.5l6 6M3 21h10"/></Glyph>;
}

export function JudgeIcon(props: IconProps) {
  return <Glyph {...props}><path d="M9 4.5h6a5 5 0 0 1 5 5v3a5 5 0 0 1-5 5h-2L8 21v-3.6a5 5 0 0 1-4-4.9v-3a5 5 0 0 1 5-5Z"/><path d="M10 9a2.2 2.2 0 1 1 3.4 1.8c-.9.6-1.4 1-1.4 2"/><circle cx="12" cy="15" r=".8" fill="currentColor" stroke="none"/></Glyph>;
}

export function DrillIcon(props: IconProps) {
  return <Glyph {...props}><path d="M20.5 9.5a8.75 8.75 0 1 0-.7 6.7M20.5 4.5v5h-5M7.5 10h8m-8 4h5"/></Glyph>;
}

export function NewScriptIcon(props: IconProps) {
  return <Glyph {...props}><path d="M13 3.5H6A2 2 0 0 0 4 5.5v13A2 2 0 0 0 6 20.5h9M13 3.5l5 5h-5zM7.5 11h4m-4 3.5h3M18 12.5v8m-4-4h8"/></Glyph>;
}

export function PasteTypeIcon(props: IconProps) {
  return <Glyph {...props}><path d="M4 5h10M4 9.5h5M4 14h3M4 19h16M10 13.5l7.8-7.8a1.8 1.8 0 0 1 2.5 2.5L12.5 16 9 17zM16 7.5l2.5 2.5"/></Glyph>;
}

export function OpenFileIcon(props: IconProps) {
  return <Glyph {...props}><path d="M4 18V6.5A1.5 1.5 0 0 1 5.5 5H9l2.5 2.5H18a1.5 1.5 0 0 1 1.5 1.5v2M4 18l2.3-6.5a1.5 1.5 0 0 1 1.4-1h12.8a1 1 0 0 1 .95 1.3l-2 6A2 2 0 0 1 17.5 19h-12A1.5 1.5 0 0 1 4 18Z"/></Glyph>;
}

export function PhotoIcon(props: IconProps) {
  return <Glyph {...props}><path d="M4 8a1.5 1.5 0 0 1 1.5-1.5H8l1.5-2h5l1.5 2h2.5A1.5 1.5 0 0 1 20 8v10a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18Z"/><circle cx="12" cy="13" r="3.5"/><circle cx="17" cy="9.5" r=".65" fill="currentColor" stroke="none"/></Glyph>;
}

export function DictateIcon(props: IconProps) {
  return <Glyph {...props}><path d="M3.5 10v4M7.75 7v10M12 3.5v17M16.25 6v12m4.25-8v4"/></Glyph>;
}

export function ArchiveIcon(props: IconProps) {
  return <Glyph {...props}><rect x="3.5" y="4" width="17" height="4.5" rx="1.5"/><path d="M5.5 8.5v9.75A1.75 1.75 0 0 0 7.25 20h9.5a1.75 1.75 0 0 0 1.75-1.75V8.5M9 12h6"/></Glyph>;
}

export function DeleteIcon(props: IconProps) {
  return <Glyph {...props}><path d="M4 7h16M9 7V4.5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1V7M6 7l.8 11.5a2 2 0 0 0 2 2h6.4a2 2 0 0 0 2-2L18 7M10 11.5v5m4-5v5"/></Glyph>;
}

export function RestoreIcon(props: IconProps) {
  return <Glyph {...props}><path d="M4 13v5.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V13M4 13h4.5l1.5 3h4l1.5-3H20M12 12V3.5m-4 4 4-4 4 4"/></Glyph>;
}

export function UndoIcon(props: IconProps) {
  return <Glyph {...props}><path d="m9 5-5 5 5 5M4 10h9a6 6 0 0 1 6 6v3"/></Glyph>;
}

export function BackIcon(props: IconProps) {
  return <Glyph {...props}><path d="M14.5 6 8.5 12l6 6"/></Glyph>;
}

export function CloseIcon(props: IconProps) {
  return <Glyph {...props}><path d="m6 6 12 12M18 6 6 18"/></Glyph>;
}

export function ExpandIcon(props: IconProps) {
  return <Glyph {...props}><rect x="3.5" y="5" width="17" height="14" rx="1.5"/><path d="M7 12h10m-7-3-3 3 3 3m4-6 3 3-3 3"/></Glyph>;
}

export function CollapseIcon(props: IconProps) {
  return <Glyph {...props}><rect x="3.5" y="5" width="17" height="14" rx="1.5"/><path d="M6.5 12h3.75m-2.5-2.5 2.5 2.5-2.5 2.5M17.5 12h-3.75m2.5-2.5-2.5 2.5 2.5 2.5"/></Glyph>;
}

export function SearchIcon(props: IconProps) {
  return <Glyph {...props}><circle cx="10.25" cy="10.25" r="6.25"/><path d="m15 15 5 5"/></Glyph>;
}

export function MoreIcon(props: IconProps) {
  return <Glyph {...props}><circle cx="6" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="18" cy="12" r="1.5" fill="currentColor" stroke="none"/></Glyph>;
}

export function CheckIcon(props: IconProps) {
  return <Glyph {...props}><path d="m4.5 12 5 5L20 6.5"/></Glyph>;
}

export function WarningIcon(props: IconProps) {
  return <Glyph {...props}><path d="M10.4 4.8a1.8 1.8 0 0 1 3.2 0l7.1 12.5a1.8 1.8 0 0 1-1.6 2.7H4.9a1.8 1.8 0 0 1-1.6-2.7ZM12 9v4.5"/><circle cx="12" cy="16.5" r=".85" fill="currentColor" stroke="none"/></Glyph>;
}

export function SyncIcon(props: IconProps) {
  return <Glyph {...props}><path d="M4.5 10a7.75 7.75 0 0 1 13.3-3.7L20 8.5M20 3.5v5h-5M19.5 14a7.75 7.75 0 0 1-13.3 3.7L4 15.5M4 20.5v-5h5"/></Glyph>;
}

export function AccountIcon(props: IconProps) {
  return <Glyph {...props}><circle cx="12" cy="9" r="3.5"/><path d="M5.5 19.5a6.5 6.5 0 0 1 13 0"/></Glyph>;
}

export function SettingsIcon(props: IconProps) {
  return <Glyph {...props}><path d="M10 3.5h4l.6 2.7 1.7 1 2.7-.8 2 3.5-2.1 1.9v2.1l2.1 1.9-2 3.5-2.7-.8-1.7 1-.6 2h-4l-.6-2-1.7-1-2.7.8-2-3.5 2.1-1.9v-2.1L3 9.9l2-3.5 2.7.8 1.7-1Z"/><circle cx="12" cy="12.5" r="3"/></Glyph>;
}

export function SheetUnderIcon(props: IconProps) {
  return <Glyph {...props}><path d="M10 5h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-4M10 5a2 2 0 0 0-2 2v2M5.5 9h7a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 12.5 20h-7A1.5 1.5 0 0 1 4 18.5v-8A1.5 1.5 0 0 1 5.5 9Zm1.5 4h4m-4 3.5h3"/></Glyph>;
}

export function SheetOverIcon(props: IconProps) {
  return <Glyph {...props}><path d="M8 9H5.5A1.5 1.5 0 0 0 4 10.5v8A1.5 1.5 0 0 0 5.5 20h7A1.5 1.5 0 0 0 14 18.5V17M10 5h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm1 4h6m-6 3.5h4"/></Glyph>;
}

export function TextSizeIcon(props: IconProps) {
  return <Glyph {...props}><path d="m3 17 3.5-9L10 17m-5.5-3.5h4M12 18.5 16.5 5 21 18.5m-7.5-4.75h6"/></Glyph>;
}

export function PaletteIcon(props: IconProps) {
  return <Glyph {...props}><path d="M12 3.5a8.5 8.5 0 1 0 0 17h1.5a1.75 1.75 0 0 0 1.4-2.8l-.6-.8a1.2 1.2 0 0 1 1-1.9H18a2.5 2.5 0 0 0 2.5-2.5A9 9 0 0 0 12 3.5Z"/><circle cx="8" cy="8.5" r=".9" fill="currentColor" stroke="none"/><circle cx="12" cy="6.75" r=".9" fill="currentColor" stroke="none"/><circle cx="16" cy="9" r=".9" fill="currentColor" stroke="none"/><circle cx="6.5" cy="13" r=".9" fill="currentColor" stroke="none"/></Glyph>;
}

export function SidebarIcon(props: IconProps) {
  return <Glyph {...props}><rect x="3.5" y="5" width="17" height="14" rx="3.5"/><path d="M9.5 5v14"/></Glyph>;
}

export function StopIcon(props: IconProps) {
  return <Glyph {...props}><rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor" stroke="none"/></Glyph>;
}

export function BlackoutIcon(props: IconProps) {
  return <Glyph {...props}><circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor"/></Glyph>;
}

export function ForwardIcon(props: IconProps) {
  return <Glyph {...props}><path d="M9.5 6l6 6-6 6"/></Glyph>;
}

export function PlusIcon(props: IconProps) {
  return <Glyph {...props}><path d="M12 6v12M6 12h12"/></Glyph>;
}

export function UpIcon(props: IconProps) {
  return <Glyph {...props}><path d="M12 18.5V6M6.5 11.5 12 6l5.5 5.5"/></Glyph>;
}

export function TargetIcon(props: IconProps) {
  return <Glyph {...props}><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/></Glyph>;
}

export function GavelIcon(props: IconProps) {
  return <Glyph {...props}><path d="m14 5 5 5M11.5 7.5l5 5M13 6.5l-6 6 4.5 4.5 6-6M9.25 14.75 4 20"/></Glyph>;
}

/** "Partly": a tilde, so it can't be mistaken for Blackout's half-filled circle. */
export function PartlyIcon(props: IconProps) {
  return <Glyph {...props}><path d="M4.5 13.5c2.5-3.5 5-3.5 7.5 0s5 3.5 7.5 0"/></Glyph>;
}

export function ExportIcon(props: IconProps) {
  return <Glyph {...props}><path d="M12 15V4m-4.5 4.5L12 4l4.5 4.5M5 13.5v4A2.5 2.5 0 0 0 7.5 20h9a2.5 2.5 0 0 0 2.5-2.5v-4"/></Glyph>;
}

export function ChatIcon(props: IconProps) {
  return <Glyph {...props}><path d="M5.5 4.5h13a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2H11l-4.5 3.5V17h-1a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2Z"/></Glyph>;
}

export function WaveIcon(props: IconProps) {
  return <Glyph {...props}><path d="M4 12h1.5M8 8.5v7M12 5.5v13M16 8.5v7M19.5 10.5v3"/></Glyph>;
}

export function GearIcon(props: IconProps) {
  return <Glyph {...props}><circle cx="12" cy="12" r="3"/><path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6 18 18M6 18l1.4-1.4M16.6 7.4 18 6"/></Glyph>;
}

export function PencilIcon(props: IconProps) {
  return <Glyph {...props}><path d="M15.5 5.5l3 3L9 18l-4 1 1-4z"/></Glyph>;
}

export function SunIcon(props: IconProps) {
  return <Glyph {...props}><circle cx="12" cy="12" r="4"/><path d="M12 3v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4M5.6 18.4 7 17m10-10 1.4-1.4"/></Glyph>;
}

export function MoonIcon(props: IconProps) {
  return <Glyph {...props}><path d="M20 15.2A8.5 8.5 0 0 1 8.8 4a8.5 8.5 0 1 0 11.2 11.2Z"/></Glyph>;
}

export function InfoIcon(props: IconProps) {
  return <Glyph {...props}><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r=".7" fill="currentColor" stroke="none"/></Glyph>;
}

/** Stable names for previews and any future icon picker. */
export const icons = {
  "sun": SunIcon,
  "moon": MoonIcon,
  "info": InfoIcon,
  "pencil": PencilIcon,
  "gear": GearIcon,
  "wave": WaveIcon,
  "gavel": GavelIcon,
  "target": TargetIcon,
  "up": UpIcon,
  "plus": PlusIcon,
  "forward": ForwardIcon,
  "blackout": BlackoutIcon,
  "stop": StopIcon,
  "sidebar": SidebarIcon,
  "outline": OutlineIcon,
  "coach": CoachIcon,
  "rehearse": RehearseIcon,
  "mic": MicIcon,
  "mic-off": MicOffIcon,
  "pause": PauseIcon,
  "finish": FinishIcon,
  "hint": HintIcon,
  "judge": JudgeIcon,
  "drill": DrillIcon,
  "new-script": NewScriptIcon,
  "paste-type": PasteTypeIcon,
  "open-file": OpenFileIcon,
  "photo": PhotoIcon,
  "dictate": DictateIcon,
  "archive": ArchiveIcon,
  "delete": DeleteIcon,
  "restore": RestoreIcon,
  "undo": UndoIcon,
  "back": BackIcon,
  "close": CloseIcon,
  "expand": ExpandIcon,
  "collapse": CollapseIcon,
  "search": SearchIcon,
  "more": MoreIcon,
  "check": CheckIcon,
  "warning": WarningIcon,
  "sync": SyncIcon,
  "account": AccountIcon,
  "settings": SettingsIcon,
  "sheet-under": SheetUnderIcon,
  "sheet-over": SheetOverIcon,
  "text-size": TextSizeIcon,
  "palette": PaletteIcon,
} as const;

export type IconName = keyof typeof icons;
