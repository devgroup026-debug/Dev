"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FiPlusCircle,  FiUserPlus, FiShoppingCart, FiRotateCcw, FiBox, FiFileText, FiSend, FiArrowLeft, FiBookOpen } from "react-icons/fi";

export default function PurchasePage() {
  const router = useRouter();
  const [perms, setPerms] = useState<any>({});
  useEffect(() => {
    try {
      const u = JSON.parse(localStorage.getItem("oms_user") || "{}");
      const owner = ["chintan", "hitesh"].includes(String(u.username || "").trim().toLowerCase());
      setPerms({ ...(u.permissions || {}), ...(owner ? { boss: true } : {}) });
    } catch {}
  }, []);
  const canPricelist = !!perms.boss || !!perms.pricelist || !!perms.pricelistManage || !!perms.pricelistReceived;
  const canCatalogue = !!perms.boss || !!perms.itemCatalogue;

  // Menu items - No popup logic here, just standard routing
  const purchaseMenu = [
   // { name: "Add Purchase", path: "/dashboard/purchase/add-purchase", icon: <FiShoppingCart />, color: "bg-[#1d63ff]" },
    //{ name: "Payment of Purchase", path: "/dashboard/purchase/payment", icon: <FiPlusCircle />, color: "bg-[#00a86b]" },
    //{ name: "Purchase Return", path: "/dashboard/purchase/return", icon: <FiRotateCcw />, color: "bg-[#f20505]" },
    { name: "Purchase", path: "/dashboard/purchase/purchase", icon: <FiSend />, color: "bg-[#00a86b]" },
    { name: "Pricelist", path: "/dashboard/purchase/pricelist", icon: <FiFileText />, color: "bg-[#f97316]" },
    { name: "Add Vendor", path: "/dashboard/purchase/add-vendor", icon: <FiUserPlus />, color: "bg-[#8b2ef5]" },
    { name: "Item Catalogue", path: "/dashboard/purchase/item-catalogue", icon: <FiBookOpen />, color: "bg-[#0d9488]" },
    //{ name: "Purchase Reports", path: "/dashboard/purchase/reports", icon: <FiFileText />, color: "bg-[#5c5cf5]" },
    
  ];

  return (
    <div className="p-4 md:p-12">
      <div className="max-w-7xl mx-auto">
        {/* Navigation Header */}
        <button 
          onClick={() => router.push("/dashboard")} 
          className="flex items-center gap-2 text-slate-500 hover:text-blue-600 transition-colors mb-8 font-bold text-xs uppercase tracking-[0.2em]"
        >
          <FiArrowLeft /> Back to Dashboard
        </button>

        {/* Section Header */}
        <div className="mb-8 ml-2">
          <h1 className="text-2xl font-black text-slate-800 uppercase tracking-tight">Purchase</h1>
          <p className="text-slate-500 text-[10px] font-bold tracking-[0.2em] uppercase">Internal Management System</p>
        </div>

        {/* Grid Menu */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {purchaseMenu.filter((item) => (item.name !== "Pricelist" || canPricelist) && (item.name !== "Item Catalogue" || canCatalogue)).map((item) => (
            <button
              key={item.name}
              onClick={() => router.push(item.path)} // Fixed: Simplified to only use router.push
              className={`${item.color} flex items-center p-5 rounded-2xl shadow-lg hover:shadow-2xl hover:scale-[1.02] transition-all duration-300 text-left group`}
            >
              {/* White Translucent Icon Box */}
              <div className="bg-white/20 p-4 rounded-xl text-white text-2xl mr-5 group-hover:rotate-12 transition-transform">
                {item.icon}
              </div>
              
              <div>
                <h3 className="text-white text-lg font-black uppercase tracking-wider leading-none">
                  {item.name}
                </h3>
                <p className="text-white/70 text-[10px] font-bold mt-1 tracking-widest uppercase">
                  MANAGE NOW
                </p>
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}