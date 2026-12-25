import React, { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Activity, ArrowDownToLine, BarChart3, Boxes, BriefcaseBusiness, CalendarDays,
  ChefHat, ChevronDown, ChevronRight, CircleDollarSign, ClipboardList, Clock3,
  CreditCard, FileText, Gift, LayoutDashboard, Menu, Moon, Package, PanelLeftClose,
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
    : !!target && target.groups.some(group => group[0] === module);
  return {
    section: validSection && validModule ? section : "overview",
    module: validSection && validModule ? module : "Executive Dashboard"
  };
}

function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem("burgr-theme") || "light");
  const [activeSection, setActiveSection] = useState(() => readSavedNavigation().section);
  const [activeModule, setActiveModule] = useState(() => readSavedNavigation().module);
  const [sidebarOpen, setSidebarOpen] = useState(() => localStorage.getItem("burgr-sidebar-open") !== "false");
  const [expandedSection, setExpandedSection] = useState("overview");
  const [query, setQuery] = useState("");
  const [installPrompt, setInstallPrompt] = useState(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("burgr-theme", theme);
  }, [theme]);

  useEffect(() => {
    const saved = { section: activeSection, module: activeModule };
    localStorage.setItem("burgr-navigation", JSON.stringify(saved));
    const params = new URLSearchParams(window.location.search);
    params.set("section", activeSection);
    params.set("module", activeModule);
    window.history.replaceState({}, "", `${window.location.pathname}?${params.toString()}${window.location.hash}`);
  }, [activeSection, activeModule]);

  useEffect(() => {
    localStorage.setItem("burgr-sidebar-open", String(sidebarOpen));
  }, [sidebarOpen]);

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
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then(registration => registration.update()).catch(() => {});
    }
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const current = sections.find(s => s.id === activeSection);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sections;
    return sections.map(section => ({
      ...section,
      groups: section.groups.filter(group => group.join(" ").toLowerCase().includes(q))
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
      ["Reservations & Waitlist", "reservations"],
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
      ["Purchasing & Receiving", "purchasing"]
    ],
    people: [
      ["Staff / Employees", "staff"],
      ["Attendance & Timekeeping", "attendance"],
      ["HR & Payroll", "payroll"]
    ],
    admin: [
      ["Roles & Permissions (RBAC)", "roles"],
      ["Audit Log", "audit"],
      ["Settings & Hardware", "settings"],
      ["Data Management", "data"]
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
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? "" : "collapsed"}`} onClick={() => { if (!sidebarOpen) setSidebarOpen(true); }}>
        <div className="brand">
          <div className="brand-mark">B</div>
          {sidebarOpen && <div><div className="brand-name">BURGR LABB</div><div className="brand-sub">ERP WORKSPACE</div></div>}
          {sidebarOpen && <button className="sidebar-collapse-circle" onClick={(event) => { event.stopPropagation(); setSidebarOpen(false); }} aria-label="Collapse sidebar"><span>←</span></button>}
        </div>
        <button className={`nav-item ${activeSection === "overview" ? "active" : ""}`} onClick={() => chooseModule({ id: "overview" }, "Executive Dashboard")}>
          <LayoutDashboard size={19}/>{sidebarOpen && <span>Executive Dashboard</span>}
        </button>
        {sidebarOpen && <div className="nav-label">BUSINESS MODULES</div>}
        <nav className="nav-list">
          {sections.map(section => {
            const Icon = section.icon;
            const items = submenuConfig[section.id];
            const expanded = expandedSection === section.id;
            return <div className="nav-group" key={section.id}>
              <button key={section.id} className={`nav-item ${activeSection === section.id ? "active" : ""}`}
                onClick={() => items ? setExpandedSection(expanded ? "" : section.id) : chooseModule(section, section.groups[0][0])}
                title={section.title}>
                <Icon size={19}/>{sidebarOpen && <span>{section.title}</span>}
              </button>
              {sidebarOpen && items && expanded && <div className="nav-submenu">
                {items.map(([label, view]) => <button key={view}
                  className={`nav-subitem ${activeSection === section.id && activeModule === label ? "active" : ""}`}
                  onClick={() => chooseSubmodule(section, label, view)}>
                  {label}
                </button>)}
              </div>}
            </div>;
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="status-dot"/>
          {sidebarOpen && <span>Fresh project workspace</span>}
        </div>
      </aside>

      {!sidebarOpen && <button className="mobile-sidebar-reopen" type="button" onClick={() => setSidebarOpen(true)} aria-label="Open navigation menu"><Menu size={19} /><span>Menu</span></button>}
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
              })[activeModule] || "staff"} />) : activeSection === "admin" && activeModule === "Settings & Hardware" ? <SettingsHardwareWorkbench /> : activeSection === "admin" && activeModule === "Data Management" ? <DataManagement /> : activeSection === "admin" && activeModule === "Roles & Permissions (RBAC)" ? <RBACCommandCenter /> : activeSection === "admin" && activeModule === "Audit Log" ? <AuditLogForensics /> : activeSection === "admin" ? <AdminSecurity initialTab={({ "Audit Log":"audit", "Settings & Hardware":"settings", "Data Management":"data" })[activeModule] || "audit"} /> : <>
              <div className="module-heading">
                <div className="eyebrow">{current?.subtitle.toUpperCase()}</div>
                <h1>{current?.title}</h1>
                <p className="lead">Select a submenu from the sidebar.</p>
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
