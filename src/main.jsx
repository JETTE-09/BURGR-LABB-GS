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

const sections = [
  {
    id: "sales", title: "Sales & Kitchen", subtitle: "Front-of-house & production", icon: ShoppingBag,
    groups: [
      ["Point of Sale (POS)", "Order entry", "Rapid burger modifier grids", "Split checks", "Dine-in / takeout / delivery"],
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
      ["Business Performance", "Executive KPIs", "Average ticket size", "Prime cost %", "Table turn time", "Top / bottom-selling burgers"]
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

function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem("burgr-theme") || "light");
  const [activeSection, setActiveSection] = useState("overview");
  const [activeModule, setActiveModule] = useState("Overview");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [query, setQuery] = useState("");
  const [installPrompt, setInstallPrompt] = useState(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("burgr-theme", theme);
  }, [theme]);

  useEffect(() => {
    const handler = (event) => { event.preventDefault(); setInstallPrompt(event); };
    window.addEventListener("beforeinstallprompt", handler);
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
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

  const chooseModule = (section, module) => {
    setActiveSection(section.id);
    setActiveModule(module);
  };

  async function installApp() {
    if (!installPrompt) return;
    installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${sidebarOpen ? "" : "collapsed"}`}>
        <div className="brand">
          <div className="brand-mark">B</div>
          {sidebarOpen && <div><div className="brand-name">BURGR LABB</div><div className="brand-sub">POS + ERP</div></div>}
          <button className="icon-button sidebar-toggle" onClick={() => setSidebarOpen(!sidebarOpen)} aria-label="Toggle sidebar">
            <PanelLeftClose size={18}/>
          </button>
        </div>
        <button className={`nav-item ${activeSection === "overview" ? "active" : ""}`} onClick={() => {setActiveSection("overview");setActiveModule("Overview");}}>
          <LayoutDashboard size={19}/>{sidebarOpen && <span>Overview</span>}
        </button>
        {sidebarOpen && <div className="nav-label">BUSINESS MODULES</div>}
        <nav className="nav-list">
          {sections.map(section => {
            const Icon = section.icon;
            return <button key={section.id} className={`nav-item ${activeSection === section.id ? "active" : ""}`}
              onClick={() => chooseModule(section, section.groups[0][0])} title={section.title}>
              <Icon size={19}/>{sidebarOpen && <><span>{section.title}</span><ChevronRight className="nav-chevron" size={15}/></>}
            </button>;
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="status-dot"/>
          {sidebarOpen && <span>Fresh project workspace</span>}
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left">
            <button className="mobile-menu icon-button" onClick={() => setSidebarOpen(!sidebarOpen)}><Menu size={20}/></button>
            <div className="breadcrumb">BURGR LABB <ChevronRight size={14}/><span>{activeModule}</span></div>
          </div>
          <div className="top-actions">
            {installPrompt && <button className="install-button" onClick={installApp}><ArrowDownToLine size={16}/> Install app</button>}
            <button className="theme-switch" onClick={() => setTheme(theme === "light" ? "dark" : "light")} aria-label="Toggle theme">
              {theme === "light" ? <Moon size={17}/> : <Sun size={17}/>}
              <span>{theme === "light" ? "Dark mode" : "Light mode"}</span>
            </button>
            <div className="avatar">BL</div>
          </div>
        </header>

        <div className="content">
          {activeSection === "overview" ? (
            <>
              <div className="welcome-row">
                <div>
                  <div className="eyebrow">BUSINESS OPERATIONS</div>
                  <h1>Welcome to <span>BURGR LABB</span></h1>
                  <p className="lead">Your POS and ERP workspace, built around the way your business runs.</p>
                </div>
                <div className="date-chip"><CalendarDays size={16}/> Operations workspace</div>
              </div>
              <section className="hero-panel">
                <div className="hero-copy">
                  <div className="hero-kicker">THE OPERATING SYSTEM</div>
                  <h2>One workspace.<br/><em>Every part of service.</em></h2>
                  <p>Sales, kitchen production, guest experience, inventory, finance, people, and administration — organized in one place.</p>
                </div>
                <div className="hero-orbit"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="orbit-core"><span>B</span></div><div className="orbit-dot"/></div>
              </section>
              <div className="section-heading"><div><div className="eyebrow">YOUR WORKSPACE</div><h2>Business categories</h2></div><span className="section-count">06 CATEGORIES</span></div>
              <div className="category-grid">
                {sections.map((section, i) => {
                  const Icon = section.icon;
                  return <button className="category-card" key={section.id} onClick={() => chooseModule(section, section.groups[0][0])}>
                    <div className="category-top"><div className="category-icon"><Icon size={21}/></div><span>0{i+1}</span></div>
                    <h3>{section.title}</h3><p>{section.subtitle}</p>
                    <div className="category-foot"><span>{section.groups.length} defined areas</span><ChevronRight size={17}/></div>
                  </button>;
                })}
              </div>
              <div className="scope-note"><ShieldCheck size={18}/><div><strong>Scope locked for initial deployment</strong><span>Only the six approved business categories are included in this project foundation.</span></div></div>
            </>
          ) : (
            <>
              <div className="module-heading">
                <div className="eyebrow">{current?.subtitle.toUpperCase()}</div>
                <h1>{current?.title}</h1>
                <p className="lead">Choose an area to continue within this business category.</p>
              </div>
              <div className="module-toolbar">
                <div className="search-box"><Search size={17}/><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Find an area in the approved modules…"/></div>
                <span className="section-count">{current?.groups.length || 0} AREAS</span>
              </div>
              <div className="module-grid">
                {(filtered.find(s => s.id === activeSection)?.groups || []).map((group, i) => (
                  <button className={`module-card ${activeModule === group[0] ? "selected" : ""}`} key={group[0]} onClick={() => setActiveModule(group[0])}>
                    <div className="module-card-top"><span className="module-index">{String(i+1).padStart(2,"0")}</span><ChevronRight size={17}/></div>
                    <h3>{group[0]}</h3>
                    <ul>{group.slice(1).map(item => <li key={item}>{item}</li>)}</ul>
                  </button>
                ))}
              </div>
              <div className="scope-note"><Activity size={18}/><div><strong>{activeModule}</strong><span>This area is mapped in the application structure. Operational workflows and data connections will be implemented in the deployment phase, without adding unapproved modules.</span></div></div>
            </>
          )}
          <footer className="footer"><span>BURGR LABB · POS + ERP</span><span>FOUNDATION BUILD · 0.1.0</span></footer>
        </div>
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
