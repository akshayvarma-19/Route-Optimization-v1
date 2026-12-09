/* ============================================================================
   shell.js — role guard plus the navigation chrome for the three portals.

   super_admin  → Overview · Branch Admins · Branches        (sidebar)
   branch_admin → Overview · Orders · Drivers · Tracking     (sidebar, own branch)
   driver       → Dashboard · Deliveries · Route · Profile   (bottom bar / rail)

   A super admin opening a branch's operational pages carries ?branch=BR-XXX;
   the branch picker in the top bar switches it. A branch admin never sees that
   picker and is pinned to their own branch.
   ========================================================================== */
window.Shell = (function () {
  "use strict";

  const NAV = {
    super_admin: [
      { href: "dashboard.html",     label: "Overview",       icon: "grid" },
      { href: "branch-admins.html", label: "Branch Admins",  icon: "users" },
      { href: "branches.html",      label: "Branches",       icon: "pin" }
    ],
    branch_admin: [
      { href: "overview.html", label: "Overview",             icon: "grid" },
      { href: "orders.html",   label: "Order Management",     icon: "box" },
      { href: "drivers.html",  label: "Driver Management",    icon: "users" },
      { href: "tracking.html", label: "Live Driver Tracking", icon: "map" }
    ],
    driver: [
      { href: "dashboard.html",  label: "Dashboard",     icon: "home" },
      { href: "deliveries.html", label: "My Deliveries", icon: "list" },
      { href: "route.html",      label: "My Route",      icon: "route" },
      { href: "profile.html",    label: "Profile",       icon: "user" }
    ]
  };

  const ROLE_LABEL = { super_admin: "Super Admin", branch_admin: "Branch Admin", driver: "Driver" };

  const logo =
    '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true">' +
    '<path d="M3 18c4 0 3-12 8-12s4 8 8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>' +
    '<circle cx="3" cy="18" r="2.2" fill="currentColor"/><circle cx="19" cy="14" r="2.2" fill="currentColor"/></svg>';

  function mockBadge() {
    return CONFIG.USE_MOCKS
      ? '<span class="chip chip-mock" title="No backend is connected — every screen is running on mock data">Mock data</span>'
      : "";
  }

  /* opts: { roles, active, section: "super"|"branch"|"driver" } */
  function mount(opts) {
    const session = Session.requireRole(opts.roles, "../");
    if (!session) return null;

    const section = opts.section ||
      (session.role === "driver" ? "driver" : (session.role === "super_admin" ? "super" : "branch"));

    if (section === "driver") mountDriver(opts, session);
    else mountSidebar(opts, session, section);

    document.querySelectorAll("[data-signout]").forEach(b =>
      b.addEventListener("click", async () => {
        await authService.signOut();
        location.replace("../index.html");
      }));
    return session;
  }

  function navFor(session, section) {
    if (section === "super") return NAV.super_admin;
    if (section === "branch") return NAV.branch_admin;
    return NAV.driver;
  }

  /* Super admins keep ?branch= when moving between a branch's pages. */
  function href(item, session, section) {
    if (section !== "branch" || session.role !== "super_admin") return item.href;
    const b = Session.branchId(session);
    return b ? item.href + "?branch=" + encodeURIComponent(b) : item.href;
  }

  function mountSidebar(opts, s, section) {
    const side = document.getElementById("side");
    if (!side) return;
    const items = navFor(s, section);
    const crossLink = s.role === "super_admin" && section === "branch"
      ? '<a href="../super/dashboard.html" style="margin-top:8px">' + UI.icon("chevron") + 'Back to all branches</a>'
      : "";
    side.innerHTML =
      '<div class="brand">' + logo + '<div><b>RouteFlow</b><br><span>' +
        UI.esc(section === "super" ? "Super Admin" : "Branch") + '</span></div></div>' +
      '<nav aria-label="Sections">' + items.map(i =>
        '<a href="' + href(i, s, section) + '"' + (i.href === opts.active ? ' aria-current="page"' : '') + '>' +
        UI.icon(i.icon) + i.label + '</a>').join("") + crossLink + '</nav>' +
      '<div class="side-f"><div class="who"><span class="av">' + UI.initials(s.name) + '</span>' +
        '<span><b>' + UI.esc(s.name) + '</b><span>' + ROLE_LABEL[s.role] + '</span></span></div>' +
        '<button class="btn btn-sm" data-signout>' + UI.icon("out", 14) + 'Sign out</button></div>';

    const right = document.querySelector(".topbar .right");
    if (right) right.insertAdjacentHTML("afterbegin", mockBadge());
  }

  function mountDriver(opts, s) {
    const top = document.getElementById("dtop");
    if (top) {
      top.innerHTML =
        '<div class="brand">' + logo + '<b>RouteFlow</b></div>' +
        '<div class="right">' + mockBadge() +
          '<button class="btn btn-sm" data-signout style="background:transparent;border-color:rgba(207,234,224,.3);color:inherit">' +
          UI.icon("out", 14) + 'Sign out</button></div>';
    }
    const nav = document.getElementById("bottomnav");
    if (nav) {
      nav.innerHTML = NAV.driver.map(i =>
        '<a href="' + i.href + '"' + (i.href === opts.active ? ' aria-current="page"' : '') + '>' +
        UI.icon(i.icon, 19) + i.label.replace("My ", "") + '</a>').join("");
    }
    const rail = document.getElementById("drail");
    if (rail) {
      rail.className = "side drail";
      rail.innerHTML =
        '<div class="brand">' + logo + '<div><b>RouteFlow</b><br><span>Driver</span></div></div>' +
        '<nav aria-label="Driver sections">' + NAV.driver.map(i =>
          '<a href="' + i.href + '"' + (i.href === opts.active ? ' aria-current="page"' : '') + '>' +
          UI.icon(i.icon) + i.label + '</a>').join("") + '</nav>' +
        '<div class="side-f"><div class="who"><span class="av">' + UI.initials(s.name) + '</span>' +
          '<span><b>' + UI.esc(s.name) + '</b><span>' + UI.esc(s.driver_id || "") + '</span></span></div>' +
          '<button class="btn btn-sm" data-signout>' + UI.icon("out", 14) + 'Sign out</button></div>';
    }
  }

  /* Branch context strip for the operational pages: a label for a branch admin,
     a switcher for a super admin working inside a branch. */
  async function branchBar(session, onChange) {
    const host = document.getElementById("branchbar");
    if (!host) return null;
    const branches = await branchService.list();
    const current = Session.branchId(session, branches.length ? branches[0].id : null);
    const b = branches.find(x => x.id === current);
    if (session.role === "branch_admin") {
      host.innerHTML = '<span class="branchtag">' + UI.icon("pin", 13) +
        UI.esc(b ? b.name : "Branch") + ' branch</span>' +
        '<span class="muted" style="font-size:12px">You see this branch only.</span>';
    } else {
      host.innerHTML = '<label class="lab" for="branchsel" style="margin-right:2px">Branch</label>' +
        '<select class="input" id="branchsel" style="width:auto">' +
        branches.map(x => '<option value="' + x.id + '"' + (x.id === current ? " selected" : "") + '>' +
          UI.esc(x.name) + (x.active ? "" : " (inactive)") + '</option>').join("") + '</select>' +
        '<span class="muted" style="font-size:12px">Super admin — switch branch to manage it.</span>';
      const sel = host.querySelector("#branchsel");
      sel.addEventListener("change", () => {
        const url = new URL(location.href);
        url.searchParams.set("branch", sel.value);
        if (onChange) onChange(sel.value, url); else location.assign(url.toString());
      });
    }
    return current;
  }

  return { mount, branchBar, NAV, ROLE_LABEL };
})();
