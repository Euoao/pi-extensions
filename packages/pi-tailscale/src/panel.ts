import { stripVTControlCharacters } from "node:util";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { coreActions } from "./core.ts";
import type { Device, Preference, Status } from "./daemon.ts";

export const commands = {
	login: "Sign in the shared Tailscale device",
	exit: "Choose or clear the shared exit node",
	on: "Route this Pi through Tailscale",
	off: "Restore this Pi’s original network",
	devices: "Browse online devices by name or IP",
	settings: "Configure DNS, incoming traffic and LAN access",
	status: "Show device, routing and shared settings",
	core: "Install, update or remove the network core",
	logs: "Inspect the last 10 tunnel attempts",
	ip: "Check the public exit IP via api.ipify.org",
	logout: "Sign out all Pi clients and clear the exit",
};

export const preferences = {
	"accept-dns": { label: "Accept DNS", help: "On: use tailnet DNS policy. Off: use only the exit’s DNS proxy, never local DNS." },
	"shields-up": { label: "Shields Up", help: "Block incoming connections to the Pi device. Turning this off lets tailnet policy govern incoming connections." },
	"exit-node-allow-lan-access": { label: "Allow LAN access", help: "Allow direct connections to private IPs on this computer’s LAN. Not for hostnames or the exit node’s LAN. Approved exit subnets take priority." },
} satisfies Record<Preference, { label: string; help: string }>;

export const prefKeys = Object.keys(preferences) as Preference[];

export function completions(prefix: string) {
	let options = Object.entries(commands);
	if (prefix.startsWith("core ")) {
		options = Object.entries(coreActions).map(([key, help]) => [`core ${key}`, help]);
	} else if (prefix.startsWith("settings ")) {
		const key = prefKeys.find(k => prefix.startsWith(`settings ${k} `));
		options = key ? ["on", "off"].map(v => [`settings ${key} ${v}`, `Turn ${preferences[key].label} ${v}`])
			: prefKeys.map(k => [`settings ${k}`, preferences[k].help]);
	}
	return options.filter(([value]) => value.startsWith(prefix)).map(([value, description]) => ({ value, label: value, description }));
}

export const clean = (value: string) => stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "");
export const label = (s: Status) => clean(s.exits.find(e => e.id === s.exit)?.name || s.exit || "None");

export type Row = { id: string; label: string; value?: string; help: string; inactive?: boolean };

export function settingRows(s: Status): Row[] {
	return prefKeys.map(key => ({ id: key, ...preferences[key], value: s.settings?.[key] ? "● On" : "○ Off" }));
}

export function deviceRows(devices: Device[], selected: string): Row[] {
	const sort = new Intl.Collator(undefined, { numeric: true });
	return [...devices].sort((a, b) => Number(b.online) - Number(a.online) || sort.compare(a.name, b.name)).map(d => ({
		id: d.id,
		label: `${d.id === selected ? "✓" : d.online ? "●" : "○"} ${clean(d.name || d.id)}`,
		value: [d.online ? "" : "Offline", d.ip, d.os].filter(Boolean).map(v => clean(v!)).join(" · "),
		help: [d.exit ? "Exit node" : "Device", d.id === selected ? "Selected" : "", d.name, d.ip, d.id].filter(Boolean).map(v => clean(v!)).join(" · "),
		inactive: !d.online,
	}));
}

export function homeRows(s: Status | undefined, enabled: boolean): Row[] {
	const rows: Row[] = [];
	if (enabled || s?.state === "Running") rows.push({
		id: enabled ? "off" : "on", label: "Route this Pi", value: enabled ? s?.ready ? "● On" : "! Blocked" : "○ Off",
		help: enabled ? commands.off : "Enable only for this Pi. Requests are blocked until the shared exit is ready.",
	});
	if (!s) rows.push({ id: "core install", label: "Install core", value: "Get started  ›", help: "Download and verify the Linux x64 runtime. No Go or npm needed." });
	else if (s.state !== "Running") rows.push({ id: "login", label: "Sign in", value: s.state, help: commands.login });
	else {
		rows.push({ id: "exit", label: "Exit node", value: `${label(s)}  ›`, help: commands.exit });
		if (s.settings) {
			rows.push({ id: "devices", label: "Online devices", value: `${s.online ?? 0}  ›`, help: commands.devices });
			rows.push(...settingRows(s));
		}
		if (enabled && s.ready) rows.push({ id: "ip", label: "Public IP", value: "Check  ›", help: commands.ip });
	}
	rows.push({ id: "core", label: "Manage core", value: s?.version ? `v${s.version}  ›` : "›", help: commands.core });
	if (s) {
		rows.push({ id: "logs", label: "Connection logs", value: "›", help: commands.logs });
		if (s.state === "Running") rows.push({ id: "logout", label: "Sign out", value: "Shared", help: commands.logout });
	}
	return rows;
}

// The RPC UI only supports native dialogs. Keep the same choices and IDs on both transports.
export async function choose(ctx: ExtensionCommandContext, title: string, subtitle: string, rows: Row[], options: {
	search?: boolean; selected?: string; browse?: boolean;
} = {}) {
	if (ctx.mode !== "tui") {
		const choices = rows.map(r => [r.label, r.value, r.help].filter(Boolean).join(" · "));
		const value = await ctx.ui.select(`${title}\n${subtitle}`, choices);
		return value === undefined ? undefined : rows[choices.indexOf(value)]?.id;
	}
	const { Input, truncateToWidth, visibleWidth, wrapTextWithAnsi } = await import("@earendil-works/pi-tui");
	const longestLabel = rows.reduce((max, row) => Math.max(max, visibleWidth(row.label)), 0);
	return ctx.ui.custom<string | undefined>((tui, theme, keys, done) => {
		const input = options.search ? new Input({ prompt: "  Search: ", placeholder: "Name or IP" }) : undefined;
		let filtered = rows;
		let index = Math.max(0, rows.findIndex(r => r.id === options.selected));
		let size = 8;
		return {
			capturesViewportInput: true,
			get focused() { return input?.focused ?? false; },
			set focused(v: boolean) { if (input) input.focused = v; },
			invalidate() { input?.invalidate(); },
			handleInput(data) {
				const row = filtered[index];
				if (keys.matches(data, "tui.select.cancel")) return done(undefined);
				if (keys.matches(data, "tui.select.confirm")) {
					if (options.browse) return done(undefined);
					if (row && !row.inactive) done(row.id);
					return;
				}
				if (keys.matches(data, "tui.select.up")) index = index ? index - 1 : filtered.length - 1;
				else if (keys.matches(data, "tui.select.down")) index = (index + 1) % Math.max(1, filtered.length);
				else if (keys.matches(data, "tui.select.pageUp")) index -= size;
				else if (keys.matches(data, "tui.select.pageDown")) index += size;
				else if (input) {
					const old = input.getValue();
					input.handleInput(data);
					if (input.getValue() !== old) {
						const query = input.getValue().trim().toLowerCase();
						filtered = rows.filter(r => `${r.label} ${r.value ?? ""}`.toLowerCase().includes(query));
						index = 0;
					}
				}
				index = Math.max(0, Math.min(filtered.length - 1, index));
				tui.requestRender();
			},
			render(width) {
				if (width < 12) return [truncateToWidth("Esc · Back", width)];
				const fg = theme.fg.bind(theme);
				const bar = fg("border", "─".repeat(width));
				const lines = [bar, fg("accent", theme.bold(`  ${title}`)), fg("muted", `  ${subtitle}`)];
				if (input) lines.push(...input.render(width));
				lines.push("");
				size = Math.max(1, Math.min(12, tui.terminal.rows - lines.length - 9));
				const start = Math.max(0, Math.min(index - Math.floor(size / 2), filtered.length - size));
				if (!filtered.length) lines.push(fg("muted", rows.length ? "  No matches" : "  No online devices"));
				const labelWidth = Math.min(longestLabel, Math.floor((width - 6) / 2));
				for (const [offset, row] of filtered.slice(start, start + size).entries()) {
					const active = index === start + offset;
					const value = truncateToWidth(row.value ?? "", width - labelWidth - 6);
					const left = truncateToWidth(row.label, labelWidth);
					const gap = " ".repeat(labelWidth - visibleWidth(left) + 2);
					const color = row.inactive ? "dim" : value === "● On" ? "success" : value === "! Blocked" ? "warning" : "muted";
					lines.push((active ? fg("accent", theme.bold(`› ${left}`)) : `  ${row.inactive ? fg("dim", left) : left}`) + gap + fg(color, value));
				}
				const row = filtered[index];
				lines.push("");
				if (row) lines.push(...wrapTextWithAnsi(row.help, width - 4).slice(0, 3).map(s => fg("muted", `  ${s}`)));
				const count = filtered.length > size ? `${index + 1}/${filtered.length} · ` : "";
				lines.push(fg("dim", `  ${count}↑↓ Move · Enter ${options.browse ? "Back" : "Select"} · Esc Back`), bar);
				return lines.map(line => truncateToWidth(line, width));
			},
		};
	}, { blocked: { kind: "question", message: title } });
}
