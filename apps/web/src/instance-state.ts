import type { ManagedInstance, RuntimeSettingDifference } from "@wickwatch/core";
import type { ManagedInstanceDetail } from "./api";
import { formatFileSize } from "./format";

/** The container wickwatch created runs another configuration version than the saved one. */
export const isOtherVersion = (managed: ManagedInstanceDetail | undefined): boolean =>
  managed?.deployment?.managed === true && managed.deployment.configVersion !== managed.config.version;

/** The container wickwatch created runs another configuration or other runtime settings than it would get now. */
export const isOutdated = (managed: ManagedInstanceDetail | undefined): boolean =>
  isOtherVersion(managed) ||
  (managed?.deployment?.managed === true && (managed.deployment.settingDifferences?.length ?? 0) > 0);

type Translate = (key: string, named: Record<string, unknown>) => string;

function settingText(t: Translate, locale: string, difference: RuntimeSettingDifference): string {
  if (difference.setting === "restart_policy") return t("deploy.settings.restartPolicy", {});
  const { current, wanted } = difference;
  const size = (bytes: number | undefined) => (bytes === undefined ? "" : formatFileSize(locale, bytes));
  const named = { current: size(current), wanted: size(wanted) };
  if (current === undefined) return t("deploy.settings.memoryMissing", named);
  if (wanted === undefined) return t("deploy.settings.memoryRemoved", named);
  // The same limit, but with swap on top.
  return t(current === wanted ? "deploy.settings.memorySwap" : "deploy.settings.memoryOther", named);
}

/** The runtime settings an instance runs differently, as sentences. */
export const settingsText = (t: Translate, locale: string, managed: ManagedInstance): string =>
  (managed.deployment?.settingDifferences ?? []).map((d) => settingText(t, locale, d)).join(" ");

/** What an outdated deployment runs, the same on the overview and the configuration tab. */
export function outdatedText(t: Translate, locale: string, managed: ManagedInstanceDetail): string {
  const parts: string[] = [];
  if (isOtherVersion(managed)) {
    const version = managed.config.version;
    const running = managed.deployment?.configVersion;
    parts.push(running ? t("deploy.outdated", { version, running }) : t("deploy.outdatedUnknown", { version }));
  }
  const settings = settingsText(t, locale, managed);
  if (settings) parts.push(settings);
  return parts.join(" ");
}
