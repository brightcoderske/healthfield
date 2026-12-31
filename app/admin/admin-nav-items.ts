import { Activity, BarChart3, BookOpen, Stethoscope, Boxes, Building2, ClipboardList, History, Megaphone, Percent, LayoutDashboard, LayoutList, MessageSquareText, Pill, Route, Send, Settings, ShieldCheck, ShoppingBasket, UserCog, Users, WalletCards } from "lucide-react";

export const adminNavGroups = [
  { label: "Daily operations", items: [
    ["/admin", "Dashboard", LayoutDashboard],
    ["/admin/walk-in-sales", "Walk-in sale", ShoppingBasket],
    ["/admin/reports", "Sales & reports", BarChart3],
    ["/admin/unmatched-payments", "Unmatched payments", WalletCards],
    ["/admin/orders", "Orders", ClipboardList],
    ["/admin/past-orders", "Past orders", History],
    ["/admin/prescriptions", "Prescriptions", ShieldCheck],
    ["/admin/consultations", "Consultations", Stethoscope],
    ["/admin/chats", "Chats", MessageSquareText],
  ] },
  { label: "Stock and catalogue", items: [
    ["/admin/inventory", "Inventory", Boxes],
    ["/admin/products", "Products", Pill],
    ["/admin/taxonomy", "Categories", LayoutList],
    ["/admin/stores", "Stores", Building2],
  ] },
  { label: "Customers and growth", items: [
    ["/admin/customers", "Customers", Users],
    ["/admin/offers", "Offers", Percent],
    ["/admin/promotional-banners", "Promotional banners", Megaphone],
    ["/admin/campaigns", "Campaigns", MessageSquareText],
    ["/admin/blogs", "Blogs", BookOpen],
  ] },
  { label: "Administration", items: [
    ["/admin/delivery", "Delivery pricing", Route],
    ["/admin/staff", "Staff", UserCog],
    ["/admin/sms", "Bulk SMS reports", Send],
    ["/admin/activity", "Activity log", Activity],
    ["/admin/settings", "Settings", Settings],
  ] },
] as const;
