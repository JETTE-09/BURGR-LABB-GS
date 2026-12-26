import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import {
  Activity, ArrowDownToLine, BarChart3, Boxes, BriefcaseBusiness, CalendarDays,
  ChefHat, ChevronRight, CircleDollarSign, ClipboardList, Clock3,
  CreditCard, FileText, Gift, LayoutDashboard, LogOut, Menu, Moon, Package, PanelLeftClose, ChevronDown,
  Search, Settings, ShieldCheck, ShoppingBag, ShoppingCart, Sun, Table2, Users,
  Utensils, Wallet, X
} from "lucide-react";
import "./styles.css";
import "./compact-bento.css";
import "./global-design-system.css";
import AuthGate from "./auth/AuthGate";
import PointOfSale from "./modules/PointOfSale";
import OrderQueueRequests from "./modules/OrderQueueRequests";
import KitchenDisplay from "./modules/KitchenDisplay";
import PrepBatchLists from "./modules/PrepBatchLists";
import RecentOrdersReceipts from "./modules/RecentOrdersReceipts";
import GuestExperience from "./modules/GuestExperience";
import CustomersCommandCenter from "./modules/CustomersCommandCenter";
import LoyaltyRewards from "./modules/LoyaltyRewards";
import PromotionsCommandCenter from "./modules/PromotionsCommandCenter";
import ReservationsCommandCenter from "./modules/ReservationsCommandCenter";
import TablesFloorPlan from "./modules/TablesFloorPlan";
import InventoryHub from "./modules/InventoryHub";
import BusinessReportPerformance from "./modules/BusinessReportPerformance";
import CashManagementCommandCenter from "./modules/CashManagementCommandCenter";
import TransactionsSalesLedgerCommandCenter from "./modules/TransactionsSalesLedgerCommandCenter";
import ExpensesPayablesCommandCenter from "./modules/ExpensesPayablesCommandCenter";
import AccountingTaxCommandCenter from "./modules/AccountingTaxCommandCenter";
import PeopleWorkforce from "./modules/PeopleWorkforce";
import StaffEmployeesCommandCenter from "./modules/StaffEmployeesCommandCenter";
import AttendanceTimekeepingCommandCenter from "./modules/AttendanceTimekeepingCommandCenter";
import HRPayrollCommandCenter from "./modules/HRPayrollCommandCenter";
import AdminSecurity from "./modules/AdminSecurity";
import AuditLogForensics from "./modules/AuditLogForensics";
import RBACCommandCenter from "./modules/RBACCommandCenter";
import SettingsHardwareWorkbench from "./modules/SettingsHardwareWorkbench";
import DataManagement from "./modules/DataManagement";
import ExecutiveDashboard from "./modules/ExecutiveDashboard";
import "./module-consistency.css";
import "./top-navigation.css";
import "./recovery-design-system.css";

const sections = [
  {
    id: "sales", title: "Sales & Kitchen", subtitle: "Front-of-house & production", icon: ShoppingBag,
    groups: [
      ["Point of Sale (POS)", "Two-column order workspace", "Modifier popup modal", "Live menu and channel price books"],
      ["Order Queue & Requests", "Incoming online / delivery requests", "Table waitlists", "Buzzer / queue numbers"],
      ["Kitchen Display (KDS)", "Grill station", "Fryer station", "Assembly / Expo station", "Drinks station", "Bump screens & prep timers"],
      ["Prep & Batch Lists", "Daily production sheets", "Par-cooked fries", "Sliced toppings", "House sauces", "Portioned patties", "Shelf-life / hold timers"],
      ["Recent Orders & Receipts", "Order history", "Reprints", "Refunds", "Manager-approved voids / comps"]
    ]
  },
  {
    id: "guests", title: "Guest Experience", subtitle: "Floor, CRM & marketing", icon: Users,
    groups: [
      ["Tables & Floor Plan", "Visual seating layout", "Table status", "Merge / transfer checks"],
      ["Reservations", "Upcoming bookings", "Walk-in waitlists", "Party sizing"],
      ["Customers & House Accounts", "Guest profiles", "Order history", "Dietary notes", "Corporate / regular credit tabs"],
      ["Loyalty & Rewards", "Points tracking", "Stamp cards", "Comeback offers"],
      ["Promotions & Discounts", "Combo meals", "Happy hour rules", "Vouchers", "Promo codes"]
    ]
  },
  {
    id: "inventory", title: "Menu, Inventory & Purchasing", subtitle: "Products & supply chain", icon: Boxes,
    groups: [
      ["Products & Menu Catalog", "Dine-in / delivery pricing tiers", "Categories", "Modifier groups"],
      ["Recipes & Costing (BOM)", "Ingredient deductions", "Food cost %", "Margins"],
      ["Inventory & Stocktakes", "Stock levels", "Unit conversions", "Low-stock alerts", "Blind physical stock counts"],
      ["Waste & Spoilage Log", "Dropped patties", "Expired buns", "Burned fries", "Staff meals"],
      ["Suppliers", "Vendor directory", "Contact information", "Ingredient price history"],
      ["Purchasing (PO & GRN)", "Purchase Orders", "Goods Received Notes", "Restocking workflows"]
    ]
  },
  {
    id: "finance", title: "Finance & Analytics", subtitle: "Cash, accounting & performance", icon: CircleDollarSign,
    groups: [
      ["Cash Management", "Shift floats", "Cash drawer drops / payouts", "End-of-shift X / Z readings"],
      ["Transactions & Sales Ledger", "Sales by payment method", "Sales by channel", "Tax breakdown"],
      ["Expenses & Payables", "Operating costs", "Unpaid supplier invoices (A/P)"],
      ["Accounting & Tax", "Chart of accounts", "Profit & Loss snapshots", "Cash flow", "Tax-ready exports"],
      ["Business Report & Performance", "Executive KPIs", "Average ticket size", "Prime cost %", "Table turn time", "Top / bottom-selling burgers", "Reports & Exports"]
    ]
  },
  {
    id: "people", title: "People & Workforce", subtitle: "Staff, scheduling & payroll", icon: BriefcaseBusiness,
    groups: [
      ["Staff / Employees", "Directory", "Profiles", "Role assignments", "Shift scheduling", "Labor-cost-vs-sales targets"],
      ["Attendance & Timekeeping", "Clock-ins", "Break tagging", "Clock-outs", "In-store POS clock-in restrictions"],
      ["HR & Payroll", "Automated hours", "Overtime", "Tip pooling / distribution", "Deductions", "Payslips"]
    ]
  },
  {
    id: "admin", title: "Administration & Security", subtitle: "Permissions & system integrity", icon: ShieldCheck,
    groups: [
      ["Roles & Permissions (RBAC)", "Cashier", "Kitchen", "Shift supervisor", "Owner permissions"],
      ["Audit Log", "Voids", "Refunds", "Drawer opens", "Price edits", "Manual stock adjustments"],
      ["Settings & Hardware", "Store profile", "Tax rates", "Receipt printers", "KDS screens", "Cash drawers", "Branch syncing"],
      ["Data Management", "Automated backups", "CSV / Excel imports & exports", "System archiving"]
    ]
  },
  {
    id: "others", title: "Others", subtitle: "Workspace resources & account", icon: BriefcaseBusiness,
    groups: [
      ["Settings", "Store profile", "Preferences", "System configuration"]
    ],
    accountShortcuts: ["Employee Account", "Customer Account"]
  }
];

const quickIcons = [Utensils, ClipboardList, ChefHat, Package, Wallet, Settings];

class ModuleErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, componentStack: "" };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    this.setState({ componentStack: info?.componentStack || "" });
    console.error("[BURGR MODULE RENDER ERROR]", this.props.label, error, info?.componentStack);
  }
  render() {
    if (this.state.error) {
      return (
        <section style={{ margin: 24, padding: 24, border: "1px solid #b45309", borderRadius: 12, background: "#fff8ed", color: "#251b12" }}>
          <h2 style={{ marginTop: 0 }}>Module failed to render</h2>
          <p><strong>Module:</strong> {this.props.label}</p>
          <p>The app shell is running, but this module raised a render error. Please send this diagnostic to support.</p>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", padding: 12, background: "#241f1a", color: "#fff", borderRadius: 8, fontSize: 12 }}>{String(this.state.error?.stack || this.state.error)}{"\\n\\n"}{this.state.componentStack}</pre>
          <button onClick={() => this.setState({ error: null, componentStack: "" })}>Retry module</button>
        </section>
      );
    }
    return this.props.children;
  }
}

function readSavedNavigation() {
  const params = new URLSearchParams(window.location.search);
  const saved = (() => {
    try { return JSON.parse(localStorage.getItem("burgr-navigation") || "null"); }
    catch { return null; }
  })();
  const section = params.get("section") || saved?.section || "overview";
  const module = params.get("module") || saved?.module || "Executive Dashboard";
  const validSection = section === "overview" || sections.some(item => item.id === section);
  const target = sections.find(item => item.id === section);
  const validModule = section === "overview"
    ? module === "Executive Dashboard" || module === "Overview"
    : !!target && (target.groups.some(group => group[0] === module) || (section === "others" && module === "Knowledge Center"));
  return {
    section: validSection && validModule ? section : "overview",
    module: validSection && validModule ? module : "Executive Dashboard"
  };
}

function SettingsOnly({ theme, setTheme, density, setDensity }) {
  return (
    <section className="settings-only">
      <header className="settings-only-heading">
        <div><div className="eyebrow">OTHERS · APP PREFERENCES</div><h1>Settings</h1><p className="lead">Manage your personal workspace appearance and interface preferences.</p></div>
      </header>
      <div className="settings-only-grid">
        <article className="settings-only-card">
          <div className="settings-only-card-heading"><span className="settings-only-icon"><Sun size={18}/></span><div><h2>Appearance</h2><p>Choose how BURGR LABB looks on this device.</p></div></div>
          <div className="settings-only-control"><div><b>Dark mode</b><small>Use a darker interface for lower-light environments.</small></div>
            <button type="button" role="switch" aria-checked={theme === "dark"} className={`settings-only-switch ${theme === "dark" ? "on" : ""}`} onClick={() => setTheme(theme === "light" ? "dark" : "light")}><span/></button>
          </div>
          <div className="settings-only-choice"><span>Current theme</span><b>{theme === "dark" ? "Dark" : "Light"}</b></div>
        </article>
        <article className="settings-only-card">
          <div className="settings-only-card-heading"><span className="settings-only-icon"><PanelLeftClose size={18}/></span><div><h2>Interface density</h2><p>Adjust spacing for your preferred working style.</p></div></div>
          <div className="settings-only-density">
            <button type="button" className={density === "comfortable" ? "active" : ""} onClick={() => setDensity("comfortable")}><b>Comfortable</b><small>More breathing room</small></button>
            <button type="button" className={density === "compact" ? "active" : ""} onClick={() => setDensity("compact")}><b>Compact</b><small>More content on screen</small></button>
          </div>
        </article>
        <article className="settings-only-card settings-only-info">
          <div className="settings-only-card-heading"><span className="settings-only-icon"><Settings size={18}/></span><div><h2>Personal preferences</h2><p>These preferences are saved locally on this device and do not change store-wide settings.</p></div></div>
          <p>Store profile, tax rules, POS behavior, hardware, terminals, and integrations remain under <b>Control → Settings &amp; Hardware</b>.</p>
        </article>
      </div>
    </section>
  );
}

function App({ onSignOut, sessionUser, sessionMember, sessionRole }) {
  const [theme, setTheme] = useState(() => localStorage.getItem("burgr-theme") || "light");
  const [density, setDensity] = useState(() => localStorage.getItem("burgr-density") || "comfortable");
  const [activeSection, setActiveSection] = useState(() => readSavedNavigation().section);
  const [activeModule, setActiveModule] = useState(() => readSavedNavigation().module);
  const [menuOpen, setMenuOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const [expandedSection, setExpandedSection] = useState(() => readSavedNavigation().section);
  const [query, setQuery] = useState("");
  const [installPrompt, setInstallPrompt] = useState(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("burgr-theme", theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.density = density;
    localStorage.setItem("burgr-density", density);
  }, [density]);

  // Close the menu when an interaction lands outside its popup. Header
  // controls remain usable: the menu toggle handles its own open/close state.
  useEffect(() => {
    if (!menuOpen && !accountOpen && !knowledgeOpen) return;
    const closeOnOutsidePointer = (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".header-menu-panel, .header-menu-button, .account-menu-panel, .account-menu-button, .knowledge-center-modal, .header-knowledge-button")) return;
      setMenuOpen(false);
      setAccountOpen(false);
      setKnowledgeOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [menuOpen, accountOpen, knowledgeOpen]);

  useEffect(() => {
    const saved = { section: activeSection, module: activeModule };
    localStorage.setItem("burgr-navigation", JSON.stringify(saved));
    const params = new URLSearchParams(window.location.search);
    params.set("section", activeSection);
    params.set("module", activeModule);
    window.history.replaceState({}, "", `${window.location.pathname}?${params.toString()}${window.location.hash}`);
  }, [activeSection, activeModule]);

  useEffect(() => {
    const restore = () => {
      const saved = readSavedNavigation();
      setActiveSection(saved.section);
      setActiveModule(saved.module);
      setExpandedSection(saved.section);
    };
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  useEffect(() => {
    const handler = (event) => { event.preventDefault(); setInstallPrompt(event); };
    window.addEventListener("beforeinstallprompt", handler);
    // Do not register a service worker while the stale-controller cleanup
    // is active in index.html. Always load the current deployed app shell.
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const current = sections.find(s => s.id === activeSection);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sections;
    return sections.map(section => ({
      ...section,
      groups: section.title.toLowerCase().includes(q)
        ? section.groups
        : section.groups.filter(group => group.join(" ").toLowerCase().includes(q))
    })).filter(section => section.groups.length);
  }, [query]);

  const submenuConfig = {
    sales: [
      ["Point of Sale (POS)", "pos"],
      ["Order Queue & Requests", "queue"],
      ["Kitchen Display (KDS)", "kitchen"],
      ["Prep & Batch Lists", "prep"],
      ["Recent Orders & Receipts", "history"]
    ],
    guests: [
      ["Tables & Floor Plan", "tables"],
      ["Reservations", "reservations"],
      ["Customers & House Accounts", "guests"],
      ["Loyalty & Rewards", "loyalty"],
      ["Promotions & Discounts", "promotions"]
    ],
    finance: [
      ["Cash Management", "cash"],
      ["Transactions & Sales Ledger", "ledger"],
      ["Expenses & Payables", "payables"],
      ["Accounting & Tax", "accounting"],
      ["Business Report & Performance", "business"]
    ],
    inventory: [
      ["Products & Menu Catalog", "catalog"],
      ["Recipes & Costing (BOM)", "recipes"],
      ["Inventory & Stocktakes", "stock"],
      ["Waste & Spoilage Log", "waste"],
      ["Suppliers", "suppliers"],
      ["Purchasing (PO & GRN)", "purchasing"]
    ],
    people: [
      ["Staff / Employees", "staff"],
      ["Attendance & Timekeeping", "attendance"],
      ["HR & Payroll", "payroll"]
    ],
    admin: [
      ["Roles & Permissions (RBAC)", "roles"],
      ["Audit Log", "audit"],
      ["Settings & Hardware", "settings-hardware"],
      ["Data Management", "data"]
    ],
    others: [
      ["Settings", "settings"]
    ]
  };

  const chooseModule = (section, module) => {
    const nextSection = section.id;
    const nextModule = module;
    const params = new URLSearchParams(window.location.search);
    params.set("section", nextSection);
    params.set("module", nextModule);
    window.history.pushState({}, "", `${window.location.pathname}?${params.toString()}${window.location.hash}`);
    setActiveSection(nextSection);
    setActiveModule(nextModule);
    setExpandedSection(nextSection);
    setMenuOpen(false);
    setAccountOpen(false);
    setKnowledgeOpen(false);
    setQuery("");
  };

  const chooseSubmodule = (section, label, view) => {
    chooseModule(section, label);
    setExpandedSection(section.id);
  };

  async function installApp() {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  }

  return (
    <div className="app-shell app-shell-topnav">
      <header className="app-header">
        <button className="header-brand" type="button" onClick={() => chooseModule({ id: "overview" }, "Executive Dashboard")} aria-label="BURGR LABB home">
          <span className="header-brand-copy"><strong>BURGR LABB</strong></span>
        </button>

        <nav className="top-module-nav" aria-label="Business modules">
          <button className={`top-module-link ${activeSection === "overview" ? "active" : ""}`} type="button" onClick={() => chooseModule({ id: "overview" }, "Executive Dashboard")}>
            <LayoutDashboard size={16}/><span>Overview</span>
          </button>
          {sections.map(section => {
            const Icon = section.icon;
            const expanded = expandedSection === section.id;
            const labels = { sales: "Operations", guests: "Customers", inventory: "Supply", finance: "Finance", people: "Workforce", admin: "Control", others: "Others" };
            return (
              <div className="top-module-group" key={section.id}>
                <button className={`top-module-link ${activeSection === section.id ? "active" : ""} ${expanded ? "expanded" : ""}`} type="button"
                  aria-expanded={expanded} onClick={() => setExpandedSection(section.id)}>
                  <Icon size={16}/><span>{labels[section.id] || section.title}</span>
                </button>
              </div>
            );
          })}
        </nav>

        {sections.map(section => {
          if (expandedSection !== section.id) return null;
          const labels = { sales: "Operations", guests: "Customers", inventory: "Supply", finance: "Finance", people: "Workforce", admin: "Control" };
          const items = submenuConfig[section.id] || [];
          return (
            <nav className="top-module-subnav" aria-label={`${labels[section.id] || section.title} submodules`} key={section.id}>
              <span className="top-module-subnav-label">{labels[section.id] || section.title}</span>
              {items.map(([label, view]) => (
                <button type="button" key={view} className={`top-subnav-item ${activeSection === section.id && activeModule === label ? "active" : ""}`}
                  aria-current={activeSection === section.id && activeModule === label ? "page" : undefined}
                  onClick={() => chooseSubmodule(section, label, view)}>{label}</button>
              ))}
            </nav>
          );
        })}

        <div className="global-search">
          <input aria-label="Search business modules" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search..." onKeyDown={event => { if (event.key === "Escape") setQuery(""); }} />
          <Search size={19} aria-hidden="true"/>
          {query.trim() && <div className="global-search-results">
            {filtered.flatMap(section => section.groups.map(group => ({ section, label: group[0] }))).map(item => (
              <button type="button" key={item.section.id + item.label} onClick={() => chooseModule(item.section, item.label)}>
                <span>{item.label}</span><small>{({ sales: "Operations", guests: "Customers", inventory: "Supply", finance: "Finance", people: "Workforce", admin: "Control" })[item.section.id] || item.section.title}</small>
              </button>
            ))}
            {filtered.every(section => !section.groups.length) && <div className="search-empty">No matching modules</div>}
          </div>}
        </div>
        <div className="header-tools">
          <button className="header-menu-button modules-trigger" type="button" aria-label="Open all business modules menu" aria-expanded={menuOpen} onClick={() => { setMenuOpen(open => !open); setAccountOpen(false); setExpandedSection(""); }}>
            <span>Modules</span><ChevronDown size={15} strokeWidth={2.2}/>
          </button>
          <button type="button" className="header-knowledge-button" aria-expanded={knowledgeOpen} onClick={() => { setKnowledgeOpen(open => !open); setMenuOpen(false); setAccountOpen(false); }}>
            Knowledge Center<ChevronDown size={15} strokeWidth={2.2}/>
          </button>
          <button type="button" className="account-menu-button" aria-label="Open account menu" aria-expanded={accountOpen} onClick={() => { setAccountOpen(open => !open); setMenuOpen(false); }}>
            <Menu size={23}/>
          </button>
        </div>

        {(menuOpen || accountOpen || knowledgeOpen) && createPortal(<button type="button" className="menu-modal-backdrop account-menu-backdrop" aria-label="Close header menu" onClick={() => { setMenuOpen(false); setAccountOpen(false); setKnowledgeOpen(false); }} />, document.body)}
        {knowledgeOpen && <div className="knowledge-center-modal" role="dialog" aria-modal="true" aria-label="Knowledge Center">
          <div className="knowledge-center-modal-head"><div><span>WORKSPACE RESOURCES</span><h2>Knowledge Center</h2><p>Guides, policies, and operational references.</p></div><button type="button" aria-label="Close Knowledge Center" onClick={() => setKnowledgeOpen(false)}><X size={19}/></button></div>
          <div className="knowledge-center-modal-body"><div className="knowledge-center-empty"><FileText size={25}/><strong>Knowledge resources</strong><p>Guides, policies, and operational references will be organized here.</p></div></div>
        </div>}
        {accountOpen && <div className="account-menu-panel" role="dialog" aria-modal="true" aria-label="Account menu">
          <div className="account-menu-profile">
            <div className="account-menu-avatar">{(sessionMember?.name || sessionMember?.fullName || sessionMember?.displayName || sessionUser?.displayName || sessionUser?.email || "U").trim().charAt(0).toUpperCase()}</div>
            <div className="account-menu-identity">
              <strong>{sessionMember?.name || sessionMember?.fullName || sessionMember?.displayName || sessionUser?.displayName || sessionUser?.email?.split("@")[0] || "User"}</strong>
              <span>{sessionRole || "Staff"}</span>
              <small>{sessionUser?.email || "Email unavailable"}</small>
            </div>
          </div>
          <div className="account-menu-divider"/>
          <div className="account-menu-theme">
            <span><Moon size={17}/> Dark mode</span>
            <button type="button" role="switch" aria-checked={theme === "dark"} className={`account-theme-switch ${theme === "dark" ? "on" : ""}`} onClick={() => setTheme(theme === "light" ? "dark" : "light")}><span/></button>
          </div>
          <div className="account-menu-shortcuts">
            <button type="button" disabled title="Employee portal URL is not configured yet"><Users size={17}/>Employee shortcut</button>
            <button type="button" disabled title="Customer portal URL is not configured yet"><ShoppingBag size={17}/>Customer shortcut</button>
          </div>
          <button type="button" className="account-menu-signout" onClick={() => onSignOut?.()}><LogOut size={17}/>Sign out</button>
        </div>}
        {menuOpen && <div className="header-menu-panel" role="dialog" aria-modal="true" aria-label="Business modules">
          <div className="header-menu-panel-head"><strong>All business modules</strong><span>Choose a workspace</span></div>
          <div className="header-menu-grid">
            <section className="header-menu-section">
              <div className="header-menu-category"><LayoutDashboard size={17}/><span>Overview</span></div>
              <button type="button" className={`header-menu-item ${activeSection === "overview" ? "active" : ""}`}
                onClick={() => chooseModule({ id: "overview" }, "Executive Dashboard")}>Executive Dashboard</button>
            </section>
            {sections.map(section => {
              const Icon = section.icon;
              const labels = { sales: "Operations", guests: "Customers", inventory: "Supply", finance: "Finance", people: "Workforce", admin: "Control" };
              return <section className="header-menu-section" key={section.id}>
                <div className="header-menu-category"><Icon size={17}/><span>{labels[section.id] || section.title}</span></div>
                {section.groups.filter(group => !(section.id === "others" && group[0] === "Knowledge Center")).map(group => (
                  <button type="button" className={`header-menu-item ${activeSection === section.id && activeModule === group[0] ? "active" : ""}`} key={group[0]}
                    onClick={() => chooseModule(section, group[0])}>{group[0]}</button>
                ))}
                {section.accountShortcuts?.map(label => (
                  <button type="button" className="header-menu-item account-shortcut-pending" key={label}
                    disabled title="Destination link will be added later">{label}</button>
                ))}
              </section>;
            })}
          </div>
          <div className="header-menu-footer">
            
            <button type="button" className="header-signout-button" onClick={() => onSignOut?.()}><LogOut size={15}/> Sign out</button>
            {installPrompt && <button type="button" onClick={installApp}><ArrowDownToLine size={15}/> Install app</button>}
          </div>
        </div>}
      </header>

      <main className="main-area">
        <div className="content">
          <ModuleErrorBoundary label={`${activeSection} / ${activeModule}`}>
          {activeSection === "overview" ? (
            <ExecutiveDashboard onNavigate={(id, module) => { const section = sections.find(x => x.id === id); if (section) chooseModule(section, module || section.groups[0][0]); }} />
          ) : (
            <>
              {activeSection === "sales" ? (activeModule === "Point of Sale (POS)" ? <PointOfSale /> : activeModule === "Order Queue & Requests" ? <OrderQueueRequests /> : activeModule === "Kitchen Display (KDS)" ? <KitchenDisplay /> : activeModule === "Prep & Batch Lists" ? <PrepBatchLists /> : activeModule === "Recent Orders & Receipts" ? <RecentOrdersReceipts /> : <OrderQueueRequests />) : activeSection === "guests" ? (activeModule === "Tables & Floor Plan" ? <TablesFloorPlan /> : activeModule === "Reservations" ? <ReservationsCommandCenter /> : activeModule === "Customers & House Accounts" ? <CustomersCommandCenter /> : activeModule === "Loyalty & Rewards" ? <LoyaltyRewards /> : activeModule === "Promotions & Discounts" ? <PromotionsCommandCenter /> : <GuestExperience initialTab="guests" />) : activeSection === "inventory" ? <InventoryHub initialTab={({
                "Products & Menu Catalog":"catalog",
                "Recipes & Costing (BOM)":"recipes",
                "Inventory & Stocktakes":"stock",
                "Waste & Spoilage Log":"waste",
                "Suppliers":"suppliers",
                "Purchasing & Receiving":"purchasing",
                "Menu & Inventory":"catalog",
                "Stock Control":"stock",
                "Purchasing":"purchasing",
                "Raw Materials & Recipes":"recipes"
              })[activeModule] || "catalog"} /> : activeSection === "finance" ? (activeModule === "Cash Management" ? <CashManagementCommandCenter /> : activeModule === "Transactions & Sales Ledger" ? <TransactionsSalesLedgerCommandCenter /> : activeModule === "Expenses & Payables" ? <ExpensesPayablesCommandCenter /> : activeModule === "Accounting & Tax" ? <AccountingTaxCommandCenter /> : <BusinessReportPerformance />) : activeSection === "people" ? (activeModule === "Staff / Employees" ? <StaffEmployeesCommandCenter /> : activeModule === "Attendance & Timekeeping" ? <AttendanceTimekeepingCommandCenter /> : activeModule === "HR & Payroll" ? <HRPayrollCommandCenter /> : <PeopleWorkforce initialTab={({
                "Staff / Employees":"staff",
                "Attendance & Timekeeping":"attendance",
                "HR & Payroll":"payroll"
              })[activeModule] || "staff"} />) : activeSection === "admin" && activeModule === "Settings & Hardware" ? <SettingsHardwareWorkbench /> : activeSection === "admin" && activeModule === "Data Management" ? <DataManagement /> : activeSection === "admin" && activeModule === "Roles & Permissions (RBAC)" ? <RBACCommandCenter /> : activeSection === "admin" && activeModule === "Audit Log" ? <AuditLogForensics /> : activeSection === "admin" ? <AdminSecurity initialTab={({ "Audit Log":"audit", "Data Management":"data" })[activeModule] || "audit"} /> : activeSection === "others" && activeModule === "Settings" ? <SettingsOnly theme={theme} setTheme={setTheme} density={density} setDensity={setDensity} /> : activeSection === "others" ? <section className="module-heading"><div className="eyebrow">WORKSPACE RESOURCES</div><h1>{activeModule}</h1><p className="lead">Guides, policies, and operational references will be organized here.</p></section> : <>
              <div className="module-heading">
                <div className="eyebrow">{current?.subtitle.toUpperCase()}</div>
                <h1>{current?.title}</h1>
                <p className="lead">Select a module from the top navigation.</p>
              </div>
              </>}
            </>
          )}
          </ModuleErrorBoundary>
          <footer className="footer"><span>BURGR LABB · BUSINESS OPERATIONS</span><span>FOUNDATION BUILD · 0.1.0</span></footer>
        </div>
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<AuthGate><App /></AuthGate>);
