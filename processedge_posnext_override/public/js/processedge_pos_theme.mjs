// Standalone POS host adapter. EdgeSuite owns the preference and appearance
// resolution (including Auto/System and cross-tab storage changes).
const installed = new WeakMap();

function themeUser(target) {
  const deskUser = target.frappe?.session?.user;
  if (typeof deskUser === "string" && deskUser && deskUser !== "Guest") return deskUser;
  const cookies = String(target.document?.cookie || "").split(";").map(part => part.trim());
  if (!cookies.includes("system_user=yes")) return "";
  const raw = cookies.find(part => part.startsWith("user_id="));
  try {
    const user = decodeURIComponent(raw?.slice(8) || "");
    return user && user !== "Guest" ? user : "";
  } catch (_error) {
    return "";
  }
}

export function installPOSTheme(target, createThemeController) {
  const path = target?.location?.pathname || "";
  if (!(path === "/pos" || path.startsWith("/pos/"))) return null;
  const root = target.document?.documentElement;
  const user = themeUser(target);
  if (!root || !user || typeof createThemeController !== "function") return null;
  const existing = installed.get(target);
  if (existing?.user === user) return existing.controller;
  existing?.unsubscribe?.();
  existing?.controller.destroy?.();
  delete root.dataset.processedgePosTheme;

  // Cosmetic identity only: do not change window.frappe or authenticate anyone.
  const host = {
    document: target.document,
    frappe: { session: { user } },
    get localStorage() { return target.localStorage; },
    CustomEvent: target.CustomEvent,
  };
  for (const method of ["addEventListener", "removeEventListener", "dispatchEvent",
    "matchMedia", "setTimeout", "clearTimeout"]) {
    if (typeof target[method] === "function") host[method] = target[method].bind(target);
  }
  const controller = createThemeController(host);
  // Frappe UI's semantic surfaces and portalled dialogs use data-theme.
  // Mirror the shared resolved appearance; never persist a second preference.
  const syncNativeAppearance = () => {
    const appearance = root.dataset.edgeAppearance;
    if (appearance === "light" || appearance === "dark") root.dataset.theme = appearance;
  };
  syncNativeAppearance();
  const unsubscribe = controller.subscribe?.(syncNativeAppearance);
  installed.set(target, { user, controller, unsubscribe });
  root.dataset.processedgePosTheme = "1";
  return controller;
}

if (typeof window !== "undefined") {
  import("/assets/edgesuite_ui/js/edgeui/theme_runtime.js").then(({createThemeController}) => {
    installPOSTheme(window, createThemeController);
  }).catch(error => console.warn("POS appearance could not be loaded.", error));
}
