"use client";
import BlockGuard from "@/components/BlockGuard";
import Link from "next/link";
import { useState, useEffect } from "react";
import { FiChevronDown, FiChevronUp } from "react-icons/fi";
import { CB_PERMISSIONS } from "@/lib/cashbook/client";
import ExtTokensPanel from "@/components/ExtTokensPanel";

// Define the initial state so we can reuse it to clear the form
const initialState = {
    username: "",
    password: "",
    managerUsername: "",
    permissions: {
        addSeller: false,
        purchaseReq: false,
        addOrder: false,
        addTransporter: false,
        addMyCompanies: false,
        stock: false,
        addNewItem: false,
        addVendor: false,
        purchase: false,
        boss: false,
        users: false,
        backup: false,
        manageStock: false,
        receivePurchaseRate: false,
        stockLastRate: false,
        printLabels: false,
        hideStockItem: false,
        stockMerge: false,
        stockUnits: false,
        gemLinks: false,
        accountStatements: false,
        bankReconciliation: false,
        dashboardSummary: false,
        gemBids: false,
        generateBill: false,
        deliveryChallan: false,
        taskManager: false,
        pricelist: false,
        pricelistManage: false,
        pricelistReceived: false,
        itemCatalogue: false,
        itemCatalogueVendorRate: false,
        purchaseHistory: false,
        cashbookView: false,
        cashbookEntry: false,
        cashbookApprove: false,
        cashbookEditApproved: false,
        cashbookAdvance: false,
        cashbookOrderPayment: false,
        cashbookMasters: false,
        cashbookReports: false,
        cashbookAllEntries: false,
    },
};

const MODULE_GROUPS = [
    {
        title: "📦 Orders Module Pages",
        permissions: [
            { key: "addOrder", label: "Orders List / Create Order" },
            { key: "addSeller", label: "Register Seller" },
            { key: "addTransporter", label: "Register Transporter" },
            { key: "addMyCompanies", label: "Company Setup / My Companies" },
            { key: "deliveryChallan", label: "Delivery Challan Page" }
        ]
    },
    {
        title: "🗄️ Stock & Inventory Pages",
        permissions: [
            { key: "stock", label: "View Warehouse Stock" },
            { key: "addNewItem", label: "Configure New Item" },
            { key: "stockLastRate", label: "Hide Last Rate on Stock Page" },
            { key: "hideStockItem", label: "View Hide/Show stock item toggle column" },
            { key: "stockMerge", label: "Merge Items, Linked Names & Merge History (Undo)" },
            { key: "stockUnits", label: "Order Units: set item unit conversions (1 NOS = 3 MTR...)" }
        ]
    },
    {
        title: "🛍️ Purchase Module Pages",
        permissions: [
            { key: "purchase", label: "View Purchase" },
            { key: "purchaseReq", label: "Create Purchase Request" },
            { key: "addVendor", label: "Register Purchase Vendor" },
            { key: "receivePurchaseRate", label: "Hide Rate on Receive Purchase" },
            { key: "itemCatalogue", label: "Item Catalogue Page (photo, description, share)" },
            { key: "itemCatalogueVendorRate", label: "Item Catalogue: view & enter Vendor name and Rate" },
            { key: "purchaseHistory", label: "Purchase Request: past purchases (vendor & rate) icon" }
        ]
    },
    {
        title: "🏷️ Supplier Pricelist",
        permissions: [
            { key: "pricelist", label: "Pricelist: search, view & tag items" },
            { key: "pricelistManage", label: "Pricelist Admin: upload / add items, delete & merge tags" },
            { key: "pricelistReceived", label: "Pricelist: Received Purchase tab (view & tag)" }
        ]
    },
    {
        title: "💰 Account > Cashbook",
        permissions: CB_PERMISSIONS
    },
    {
        title: "🛡️ System & Admin Pages",
        permissions: [
            { key: "boss", label: "Super Admin Bypass (Full Access)" },
            { key: "taskManager", label: "Task Manager (assign, verify, team tasks)" },
            { key: "users", label: "Settings / User Access Page" },
            { key: "backup", label: "Database JSON Zip Backup" },
            { key: "printLabels", label: "Print Labels Page" },
            { key: "manageStock", label: "Manage Stock Page" },
            { key: "gemLinks", label: "GeM Links / Mapping Page" },
            { key: "accountStatements", label: "Account / Bank Statement Page" },
            { key: "bankReconciliation", label: "Bank Reconciliation / Learning Page" },
            { key: "dashboardSummary", label: "Summary Dashboard Page" },
            { key: "gemBids", label: "GeM Bids Page" },
            { key: "generateBill", label: "Generate Bill Page" }
        ]
    }
];

export default function ManageUsers() {
    const [formData, setFormData] = useState(initialState);
    const [users, setUsers] = useState([]);
    const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});

    const toggleGroup = (title: string) => {
        setExpandedGroups((prev) => ({
            ...prev,
            [title]: !prev[title],
        }));
    };

    const isExpanded = (title: string) => expandedGroups[title] === true;

    const expandAll = () => {
        const expanded: Record<string, boolean> = {};
        MODULE_GROUPS.forEach((g) => {
            expanded[g.title] = true;
        });
        setExpandedGroups(expanded);
    };

    const collapseAll = () => {
        const collapsed: Record<string, boolean> = {};
        MODULE_GROUPS.forEach((g) => {
            collapsed[g.title] = false;
        });
        setExpandedGroups(collapsed);
    };

    const isAllExpanded = MODULE_GROUPS.every((g) => expandedGroups[g.title] === true);

    const toggleExpandCollapseAll = () => {
        if (isAllExpanded) {
            collapseAll();
        } else {
            expandAll();
        }
    };
    const [editingId, setEditingId] = useState<string | null>(null);
    const [isMounted, setIsMounted] = useState(false);

    const fetchUsers = async () => {
        const res = await fetch("/api/users");
        const data = await res.json();
        if (res.ok) setUsers(data);
    };
    useEffect(() => {
        setIsMounted(true);
        fetchUsers();
    }, []);

    // If not mounted, return a shell or null to prevent mismatch
    if (!isMounted) return <div suppressHydrationWarning />;

    const handleCheckboxChange = (name: string) => {
        setFormData((prev) => {
            const next: any = {
                ...prev.permissions,
                [name]: !prev.permissions[name as keyof typeof prev.permissions],
            };
            // Any other Cashbook permission needs the base "view" access to open the page.
            if (name.startsWith("cashbook") && name !== "cashbookView" && next[name]) next.cashbookView = true;
            // Removing the base access removes the rest of the Cashbook permissions too.
            if (name === "cashbookView" && !next.cashbookView) {
                Object.keys(next).filter((k) => k.startsWith("cashbook")).forEach((k) => (next[k] = false));
            }
            return { ...prev, permissions: next };
        });
    };



    // 2. Combined Create and Update logic
    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const method = editingId ? "PUT" : "POST";
        const url = editingId ? `/api/users/${editingId}` : "/api/users";

        const res = await fetch(url, {
            method: method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(formData),
        });

        if (res.ok) {
            alert(editingId ? "User Updated" : "User Created");
            setFormData(initialState); // CLEAR DATA
            setEditingId(null);
            fetchUsers(); // REFRESH BOTTOM LIST
        } else {
            const err = await res.json();
            alert(err.error);
        }
    };

    // 3. Delete Logic
    const handleDelete = async (id: string) => {
        if (!confirm("Are you sure?")) return;
        const res = await fetch(`/api/users/${id}`, { method: "DELETE" });
        if (res.ok) fetchUsers();
        else alert((await res.json().catch(() => ({}))).error || "Delete failed");
    };

    // 4. Set form for editing
    const startEdit = (user: any) => {
        setEditingId(user._id);
        setFormData({
            username: user.username || "",
            password: "", // never sent by the server; blank = keep current
            managerUsername: user.managerUsername || "",
            permissions: {
                addSeller: user.permissions?.addSeller || false,
                purchaseReq: user.permissions?.purchaseReq || false,
                addOrder: user.permissions?.addOrder || false,
                addTransporter: user.permissions?.addTransporter || false,
                addMyCompanies: user.permissions?.addMyCompanies || false,
                stock: user.permissions?.stock || false,
                addNewItem: user.permissions?.addNewItem || false,
                addVendor: user.permissions?.addVendor || false,
                purchase: user.permissions?.purchase || false,
                boss: user.permissions?.boss || false,
                users: user.permissions?.users || false,
                backup: user.permissions?.backup || false,
                manageStock: user.permissions?.manageStock || false,
                receivePurchaseRate: user.permissions?.receivePurchaseRate || false,
                stockLastRate: user.permissions?.stockLastRate || false,
                printLabels: user.permissions?.printLabels || false,
                hideStockItem: user.permissions?.hideStockItem || false,
                stockMerge: user.permissions?.stockMerge || false,
                stockUnits: user.permissions?.stockUnits || false,
                gemLinks: user.permissions?.gemLinks || false,
                accountStatements: user.permissions?.accountStatements || false,
                bankReconciliation: user.permissions?.bankReconciliation || false,
                dashboardSummary: user.permissions?.dashboardSummary || false,
                gemBids: user.permissions?.gemBids || false,
                generateBill: user.permissions?.generateBill || false,
                deliveryChallan: user.permissions?.deliveryChallan || false,
                taskManager: user.permissions?.taskManager || false,
                pricelist: user.permissions?.pricelist || false,
                pricelistManage: user.permissions?.pricelistManage || false,
                pricelistReceived: user.permissions?.pricelistReceived || false,
                itemCatalogue: user.permissions?.itemCatalogue || false,
                itemCatalogueVendorRate: user.permissions?.itemCatalogueVendorRate || false,
                purchaseHistory: user.permissions?.purchaseHistory || false,
                cashbookView: user.permissions?.cashbookView || false,
                cashbookEntry: user.permissions?.cashbookEntry || false,
                cashbookApprove: user.permissions?.cashbookApprove || false,
                cashbookEditApproved: user.permissions?.cashbookEditApproved || false,
                cashbookAdvance: user.permissions?.cashbookAdvance || false,
                cashbookOrderPayment: user.permissions?.cashbookOrderPayment || false,
                cashbookMasters: user.permissions?.cashbookMasters || false,
                cashbookReports: user.permissions?.cashbookReports || false,
                cashbookAllEntries: user.permissions?.cashbookAllEntries || false,
            },
        });
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    return (
        <BlockGuard
            permission="boss"
            fallback={
                <div className="flex flex-col items-center gap-2 m-4 p-4 border border-red-200 rounded-xl bg-red-50">
                    <p className="text-red-500 font-bold uppercase">You have no Access for this Page.</p>
                    <Link
                        href="/dashboard"
                        className="text-sm bg-slate-900 text-white px-4 py-2 mt-4 rounded-lg hover:bg-slate-800 transition-all"
                    >
                        Go to Dashboard
                    </Link>
                </div>
            }
        >
            <div suppressHydrationWarning className="p-4 md:p-8 max-w-7xl mx-auto min-h-screen bg-slate-50/50 space-y-8">
                {/* PRICELIST MODULE ENTRY - access per user is set in the "Supplier Pricelist" permission group below */}
                <div className="bg-white rounded-3xl border border-slate-200 shadow-sm p-5 flex items-center justify-between flex-wrap gap-3">
                    <div>
                        <div className="text-sm font-black text-slate-800 uppercase tracking-wider">🏷️ Supplier Pricelist</div>
                        <div className="text-xs text-slate-500">Upload supplier catalogues, search &amp; tag items, Received Purchase tags</div>
                    </div>
                    <Link href="/dashboard/purchase/pricelist" className="px-5 py-2 rounded-xl bg-orange-500 hover:bg-orange-600 text-white text-xs font-black uppercase tracking-wider">
                        Open Pricelist
                    </Link>
                </div>
                {/* FORM SECTION */}
                <div className="bg-white rounded-3xl border border-slate-200 shadow-xl p-6">
                    <h2 className="text-2xl font-bold mb-6">
                        {editingId ? "✏️ Edit User Access" : "👤 Create New User"}
                    </h2>
                    <form onSubmit={handleSubmit} className="space-y-6">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <input
                                type="text"
                                placeholder="Username"
                                value={formData.username}
                                className="p-3 border rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
                                onChange={(e) => setFormData({ ...formData, username: e.target.value })}
                                required
                            />
                            <input
                                type="text"
                                placeholder={editingId ? "New password (blank = no change)" : "Password (min 8 characters)"}
                                autoComplete="new-password"
                                // The || "" prevents the "controlled/uncontrolled" warning
                                value={formData.password || ""}
                                className="p-3 border rounded-xl outline-none focus:ring-2 focus:ring-blue-500"
                                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                                required={!editingId}
                            />
                            <input
                                type="text"
                                placeholder="Task manager username (optional - who manages this user's tasks)"
                                value={formData.managerUsername || ""}
                                className="p-3 border rounded-xl outline-none focus:ring-2 focus:ring-blue-500 md:col-span-2"
                                onChange={(e) => setFormData({ ...formData, managerUsername: e.target.value.trim() })}
                            />
                        </div>

                        <div className="space-y-6">
                            <div className="flex items-center justify-between border-b pb-3 px-1">
                                <h3 className="text-sm font-black text-slate-800 uppercase tracking-wider">
                                    Page-by-Page Access Controls
                                </h3>
                                <div className="flex gap-2">
                                    <button
                                        type="button"
                                        onClick={toggleExpandCollapseAll}
                                        className="text-[10px] font-black text-blue-600 hover:text-blue-800 uppercase tracking-wider bg-blue-50 hover:bg-blue-100 px-3 py-1.5 rounded-lg transition-all"
                                    >
                                        {isAllExpanded ? "Collapse All" : "Expand All"}
                                    </button>
                                </div>
                            </div>

                            <div className="space-y-4">
                                {MODULE_GROUPS.map((group) => (
                                    <div key={group.title} className="bg-slate-50/50 rounded-2xl border border-slate-100 overflow-hidden transition-all duration-300">
                                        <button
                                            type="button"
                                            onClick={() => toggleGroup(group.title)}
                                            className="w-full flex items-center justify-between p-5 text-left select-none hover:bg-slate-100/50 transition-colors"
                                        >
                                            <h4 className="text-xs font-black text-slate-700 uppercase tracking-wider">
                                                {group.title}
                                            </h4>
                                            {isExpanded(group.title) ? (
                                                <FiChevronUp className="text-slate-500 w-5 h-5" />
                                            ) : (
                                                <FiChevronDown className="text-slate-500 w-5 h-5" />
                                            )}
                                        </button>

                                        {isExpanded(group.title) && (
                                            <div className="p-5 pt-0 border-t border-slate-100 bg-white grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                                {group.permissions.map((perm) => (
                                                    <label key={perm.key} className="flex items-center gap-3 cursor-pointer group bg-slate-50/30 p-3 rounded-xl border border-slate-200 hover:border-blue-400 hover:bg-white transition-all select-none">
                                                        <input
                                                            type="checkbox"
                                                            checked={formData.permissions[perm.key as keyof typeof formData.permissions]}
                                                            className="w-5 h-5 rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                                                            onChange={() => handleCheckboxChange(perm.key)}
                                                        />
                                                        <span className="text-xs font-bold text-slate-700">
                                                            {perm.label}
                                                        </span>
                                                    </label>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                ))}
                            </div>
                        </div>

                        <div className="flex gap-3">
                            <button type="submit" className="flex-1 bg-blue-600 text-white p-4 rounded-xl font-bold hover:bg-blue-700 transition-colors">
                                {editingId ? "Update Access" : "Create User Access"}
                            </button>
                            {editingId && (
                                <button
                                    type="button"
                                    onClick={() => { setEditingId(null); setFormData(initialState); }}
                                    className="bg-slate-200 px-6 rounded-xl font-bold"
                                >
                                    Cancel
                                </button>
                            )}
                        </div>
                    </form>
                </div>

                {/* DATA TABLE SECTION */}
                <div className="bg-white rounded-3xl border border-slate-200 shadow-xl overflow-hidden">
                    <div className="p-6 border-b">
                        <h3 className="text-xl font-bold text-slate-800">Existing Users</h3>
                    </div>
                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                            <thead className="bg-slate-50 text-slate-600 uppercase text-xs font-bold">
                                <tr>
                                    <th className="p-4">Username</th>
                                    <th className="p-4">Permissions Granted</th>
                                    <th className="p-4 text-right">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                                {users.map((user: any) => (
                                    <tr key={user._id} className="hover:bg-slate-50/50 transition-colors">
                                        <td className="p-4 font-medium text-slate-900">{user.username}</td>
                                        <td className="p-4">
                                            <div className="flex flex-wrap gap-1">
                                                {Object.entries(user.permissions || {})
                                                    .filter(([_, val]) => val === true)
                                                    .map(([key]) => (
                                                        <span key={key} className="bg-green-50 text-green-600 px-2 py-0.5 rounded text-[10px] font-bold uppercase">
                                                            {key}
                                                        </span>
                                                    ))}
                                                {Object.values(user.permissions || {}).every(v => v === false) &&
                                                    <span className="bg-red-50 text-red-600 px-2 py-0.5 rounded text-[10px] font-bold uppercase">No Access</span>
                                                }
                                                {Object.values(user.permissions || {}).every(v => v === true) &&
                                                    <span className="bg-purple-50 text-purple-600 px-2 py-0.5 rounded text-[10px] font-bold uppercase">Full Access</span>
                                                }
                                            </div>
                                        </td>
                                        <td className="p-4 text-right space-x-2">
                                            <button
                                                onClick={() => startEdit(user)}
                                                className="text-blue-600 hover:bg-blue-50 p-2 rounded-lg transition-colors"
                                            >
                                                Edit
                                            </button>
                                            <button
                                                onClick={() => handleDelete(user._id)}
                                                className="text-red-600 hover:bg-red-50 p-2 rounded-lg transition-colors"
                                            >
                                                Delete
                                            </button>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
                <BlockGuard permission="boss">
                    <ExtTokensPanel usernames={(users as any[]).map((u) => u.username).filter(Boolean)} />
                </BlockGuard>
            </div>
        </BlockGuard>
    );
}