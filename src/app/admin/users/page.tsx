"use client";

import React, { useState, useEffect, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import { PageHeader, Card, Badge, StatCard, EmptyState, ErrorBoundary } from "@/components/ui";

interface UserProfile {
  id: string;
  display_name: string | null;
  role: string;
  subscription_tier: string;
  bankroll: number;
  subscription_expires_at: string | null;
  notification_preferences: any;
  created_at: string;
  updated_at: string;
  [key: string]: any;
}

interface UserStats {
  total: number;
  admins: number;
  premium: number;
  elite: number;
  free: number;
}

const PAGE_SIZE = 25;

export default function AdminUsersPage() {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [stats, setStats] = useState<UserStats>({ total: 0, admins: 0, premium: 0, elite: 0, free: 0 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [meta, setMeta] = useState({ page: 1, pageSize: PAGE_SIZE, total: 0, totalPages: 1 });
  const [roleFilter, setRoleFilter] = useState<"all" | "user" | "admin">("all");
  const [tierFilter, setTierFilter] = useState<"all" | "free" | "premium" | "elite">("all");
  const [selectedUser, setSelectedUser] = useState<UserProfile | null>(null);
  const [updatingUser, setUpdatingUser] = useState(false);
  const [userUpdateError, setUserUpdateError] = useState<string | null>(null);

  const fetchUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();

      if (!session?.access_token) {
        setError("Not authenticated — please sign in again.");
        setLoading(false);
        return;
      }

      const headers = { Authorization: `Bearer ${session.access_token}` };

      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (roleFilter !== "all") params.set("role", roleFilter);
      if (tierFilter !== "all") params.set("subscription", tierFilter);

      const [usersRes, totalRes, adminsRes, premiumRes, eliteRes, freeRes] =
        await Promise.all([
          fetch(`/api/v1/admin/users?${params.toString()}`, { headers }),
          fetch("/api/v1/admin/users?pageSize=1", { headers }),
          fetch("/api/v1/admin/users?pageSize=1&role=admin", { headers }),
          fetch("/api/v1/admin/users?pageSize=1&subscription=premium", { headers }),
          fetch("/api/v1/admin/users?pageSize=1&subscription=elite", { headers }),
          fetch("/api/v1/admin/users?pageSize=1&subscription=free", { headers }),
        ]);

      const usersJson = await usersRes.json().catch(() => ({}));
      if (!usersRes.ok || usersJson.error) {
        throw new Error(usersJson.error || `Failed to load users (${usersRes.status})`);
      }

      setUsers(usersJson.data || []);
      if (usersJson.meta) {
        setMeta({
          page: usersJson.meta.page ?? page,
          pageSize: usersJson.meta.pageSize ?? PAGE_SIZE,
          total: usersJson.meta.total ?? 0,
          totalPages: usersJson.meta.totalPages ?? 1,
        });
      }

      const metaTotal = async (res: Response) => {
        const json = await res.json().catch(() => ({}));
        return json?.meta?.total ?? 0;
      };

      const [total, admins, premium, elite, freeU] = await Promise.all([
        metaTotal(totalRes),
        metaTotal(adminsRes),
        metaTotal(premiumRes),
        metaTotal(eliteRes),
        metaTotal(freeRes),
      ]);

      setStats({ total, admins, premium, elite, free: freeU });
    } catch (e: any) {
      setError(e?.message || "Failed to load users");
    }
    setLoading(false);
  }, [debouncedSearch, roleFilter, tierFilter, page]);

  useEffect(() => { fetchUsers(); }, [fetchUsers]);

  // Debounce the search box so each keystroke doesn't hit the API
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setUserUpdateError(null);
  }, [selectedUser?.id]);

  const updateUser = async (field: "role" | "subscription_tier", value: string) => {
    if (!selectedUser) return;
    setUpdatingUser(true);
    setUserUpdateError(null);
    try {
      const supabase = createClient();
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error("Not authenticated — please sign in again.");
      }

      const res = await fetch(`/api/v1/admin/users/${selectedUser.id}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ [field]: value }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.error || json.success === false) {
        throw new Error(json?.error?.message || `Failed to update user (${res.status})`);
      }

      const updated = json.data as UserProfile;
      setSelectedUser(updated);
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? { ...u, ...updated } : u)));
    } catch (e: any) {
      setUserUpdateError(e?.message || "Failed to update user");
    }
    setUpdatingUser(false);
  };

  const formatDate = (d: string) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const formatTime = (d: string) => new Date(d).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });

  return (
    <ErrorBoundary>
      <div>
        <PageHeader
          title="User Management"
          description="Manage user roles, subscriptions, and access."
        />

      {/* Stats */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-[12px] mb-[20px]">
        <StatCard label="Total Users" value={loading ? "—" : String(stats.total)} icon="ri-user-line" color="bg-[#1B2A4A]/5 text-[#1B2A4A]" />
        <StatCard label="Admins" value={loading ? "—" : String(stats.admins)} icon="ri-shield-user-line" color="bg-red-50 text-red-600" />
        <StatCard label="Elite" value={loading ? "—" : String(stats.elite)} icon="ri-vip-crown-line" color="bg-amber-50 text-amber-600" />
        <StatCard label="Premium" value={loading ? "—" : String(stats.premium)} icon="ri-star-line" color="bg-purple-50 text-purple-600" />
        <StatCard label="Free" value={loading ? "—" : String(stats.free)} icon="ri-user-heart-line" color="bg-green-50 text-green-600" />
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-[8px] mb-[16px]">
        <div className="relative flex-1 min-w-[200px] max-w-[320px]">
          <i className="ri-search-line absolute left-[12px] top-1/2 -translate-y-1/2 text-[14px] text-gray-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by name or ID..."
            aria-label="Search users by name or ID"
            className="w-full h-[38px] rounded-[10px] border border-gray-200 bg-white pl-[36px] pr-[12px] text-[13px] focus:outline-none focus:ring-2 focus:ring-[#1B2A4A]/20 transition-all"
          />
        </div>
        <div className="flex gap-[4px] bg-gray-100 rounded-[10px] p-[4px]">
          {(["all", "user", "admin"] as const).map((r) => (
            <button
              key={r}
              onClick={() => { setRoleFilter(r); setPage(1); }}
              className={`px-[12px] py-[6px] rounded-[8px] text-[12px] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B2A4A]/30 ${
                roleFilter === r
                  ? "bg-white text-[#0A0F1C] shadow-[0_1px_4px_rgba(0,0,0,0.06)]"
                  : "text-gray-400 hover:text-gray-600"
              }`}
            >
              {r.charAt(0).toUpperCase() + r.slice(1)}
            </button>
          ))}
        </div>
        <div className="flex gap-[4px] bg-gray-100 rounded-[10px] p-[4px]">
          {(["all", "free", "premium", "elite"] as const).map((t) => (
            <button
              key={t}
              onClick={() => { setTierFilter(t); setPage(1); }}
              className={`px-[12px] py-[6px] rounded-[8px] text-[12px] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B2A4A]/30 ${
                tierFilter === t
                  ? "bg-white text-[#0A0F1C] shadow-[0_1px_4px_rgba(0,0,0,0.06)]"
                  : "text-gray-400 hover:text-gray-600"
              }`}
            >
              {t.charAt(0).toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-[14px] p-[16px] mb-[16px] flex items-center justify-between gap-[12px]">
          <div className="flex items-center gap-[8px]">
            <i className="ri-error-warning-line text-red-500" />
            <span className="text-[13px] font-medium text-red-700">{error}</span>
          </div>
          <button
            onClick={fetchUsers}
            className="text-[12px] font-semibold text-red-600 hover:text-red-700 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 rounded-[4px] px-[4px]"
          >
            Retry
          </button>
        </div>
      )}

      {/* Users table */}
      {loading ? (
        <div className="space-y-[6px]">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-[52px] bg-white rounded-[10px] animate-pulse" />
          ))}
        </div>
      ) : users.length === 0 ? (
        <EmptyState
          icon="ri-user-line"
          title="No users found"
          description={search ? "Try a different search term." : "No users have signed up yet."}
        />
      ) : (
        <Card padding="none" className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="border-b border-gray-100">
                  <th className="text-left text-[10px] font-semibold text-gray-400 uppercase tracking-wider px-[16px] py-[10px]">User</th>
                  <th className="text-left text-[10px] font-semibold text-gray-400 uppercase tracking-wider px-[16px] py-[10px]">Role</th>
                  <th className="text-left text-[10px] font-semibold text-gray-400 uppercase tracking-wider px-[16px] py-[10px]">Plan</th>
                  <th className="text-left text-[10px] font-semibold text-gray-400 uppercase tracking-wider px-[16px] py-[10px]">Bankroll</th>
                  <th className="text-left text-[10px] font-semibold text-gray-400 uppercase tracking-wider px-[16px] py-[10px]">Joined</th>
                  <th className="text-right text-[10px] font-semibold text-gray-400 uppercase tracking-wider px-[16px] py-[10px]">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((user) => (
                  <tr
                    key={user.id}
                    className="border-b border-gray-50 last:border-0 hover:bg-gray-50/50 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#1B2A4A]/30"
                    onClick={() => setSelectedUser(user)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") setSelectedUser(user);
                    }}
                    tabIndex={0}
                    role="button"
                    aria-label={`View details for ${user.display_name || user.id}`}
                  >
                    <td className="px-[16px] py-[12px]">
                      <div className="flex items-center gap-[10px]">
                        <div className={`w-[32px] h-[32px] rounded-full flex items-center justify-center flex-none ${
                          user.role === "admin" ? "bg-red-50" : "bg-[#1B2A4A]/5"
                        }`}>
                          <span className={`text-[12px] font-bold ${user.role === "admin" ? "text-red-600" : "text-[#1B2A4A]"}`}>
                            {(user.display_name || "U").charAt(0).toUpperCase()}
                          </span>
                        </div>
                        <div className="min-w-0">
                          <span className="text-[13px] font-medium text-[#0A0F1C] block truncate">
                            {user.display_name || "Unnamed"}
                          </span>
                          <span className="text-[10px] text-gray-400 font-mono-data">
                            {user.id.slice(0, 8)}...
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="px-[16px] py-[12px]">
                      <Badge variant={user.role === "admin" ? "danger" : "default"} size="sm">
                        {user.role === "admin" ? "Admin" : "User"}
                      </Badge>
                    </td>
                    <td className="px-[16px] py-[12px]">
                      <Badge
                        variant={
                          user.subscription_tier === "elite"
                            ? "warning"
                            : user.subscription_tier === "premium"
                              ? "info"
                              : "default"
                        }
                        size="sm"
                      >
                        {user.subscription_tier === "elite"
                          ? "Elite"
                          : user.subscription_tier === "premium"
                            ? "Premium"
                            : "Free"}
                      </Badge>
                    </td>
                    <td className="px-[16px] py-[12px]">
                      <span className="text-[13px] font-mono-data text-[#0A0F1C]">
                        ${(user.bankroll || 0).toFixed(2)}
                      </span>
                    </td>
                    <td className="px-[16px] py-[12px]">
                      <span className="text-[12px] text-gray-400">
                        {formatDate(user.created_at)}
                      </span>
                    </td>
                    <td className="px-[16px] py-[12px] text-right" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={() => setSelectedUser(user)}
                        aria-label={`View details for ${user.display_name || user.id}`}
                        className="text-[11px] text-gray-400 hover:text-[#1B2A4A] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B2A4A]/30 rounded-[4px] px-[4px]"
                      >
                        <i className="ri-eye-line" /> View
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="px-[16px] py-[10px] border-t border-gray-100 text-[11px] text-gray-400">
            Showing {users.length} of {meta.total} users
          </div>
        </Card>
      )}

      {/* Pagination */}
      {meta.totalPages > 1 && (
        <div className="flex items-center justify-between mt-[12px]">
          <span className="text-[11px] text-gray-400">
            Page {meta.page} of {meta.totalPages}
          </span>
          <div className="flex items-center gap-[6px]">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
              aria-label="Previous page"
              className="px-[10px] py-[5px] rounded-[8px] text-[11px] font-semibold bg-white border border-gray-200 text-gray-500 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B2A4A]/30"
            >
              <i className="ri-arrow-left-s-line" /> Prev
            </button>
            {(() => {
              const total = meta.totalPages;
              const start = Math.max(1, Math.min(page - 2, total - 4));
              const nums = Array.from({ length: Math.min(5, total) }, (_, i) => start + i);
              return nums.map((n) => (
                <button
                  key={n}
                  onClick={() => setPage(n)}
                  aria-label={`Page ${n}`}
                  aria-current={n === page ? "page" : undefined}
                  className={`w-[28px] h-[28px] rounded-[8px] text-[11px] font-semibold transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B2A4A]/30 ${
                    n === page
                      ? "bg-[#1B2A4A] text-white"
                      : "bg-white border border-gray-200 text-gray-500 hover:bg-gray-50"
                  }`}
                >
                  {n}
                </button>
              ));
            })()}
            <button
              onClick={() => setPage((p) => Math.min(meta.totalPages, p + 1))}
              disabled={page >= meta.totalPages}
              aria-label="Next page"
              className="px-[10px] py-[5px] rounded-[8px] text-[11px] font-semibold bg-white border border-gray-200 text-gray-500 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B2A4A]/30"
            >
              Next <i className="ri-arrow-right-s-line" />
            </button>
          </div>
        </div>
      )}

      {/* User Detail Drawer */}
      {selectedUser && (
        <div className="fixed inset-0 z-50 flex justify-end" onClick={() => setSelectedUser(null)}>
          <div className="absolute inset-0 bg-black/20 backdrop-blur-[2px]" />
          <div
            className="relative w-full max-w-[420px] bg-white shadow-2xl overflow-y-auto animate-in slide-in-from-right"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="sticky top-0 bg-white border-b border-gray-100 px-[24px] py-[16px] flex items-center justify-between z-10">
              <div className="flex items-center gap-[12px]">
                <div className={`w-[40px] h-[40px] rounded-full flex items-center justify-center ${
                  selectedUser.role === "admin" ? "bg-red-50" : "bg-[#1B2A4A]/5"
                }`}>
                  <span className={`text-[16px] font-bold ${selectedUser.role === "admin" ? "text-red-600" : "text-[#1B2A4A]"}`}>
                    {(selectedUser.display_name || "U").charAt(0).toUpperCase()}
                  </span>
                </div>
                <div>
                  <h3 className="text-[15px] font-semibold text-[#0A0F1C]">
                    {selectedUser.display_name || "Unnamed User"}
                  </h3>
                  <p className="text-[11px] text-gray-400 font-mono-data">{selectedUser.id}</p>
                </div>
              </div>
              <button
                onClick={() => setSelectedUser(null)}
                aria-label="Close user details"
                className="w-[32px] h-[32px] rounded-full bg-gray-100 flex items-center justify-center hover:bg-gray-200 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1B2A4A]/30"
              >
                <i className="ri-close-line text-[16px] text-gray-500" />
              </button>
            </div>

            {/* Details */}
            <div className="px-[24px] py-[20px] space-y-[20px]">
              {/* Role & Plan */}
              <div>
                <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider block mb-[8px]">
                  Account Details
                </label>
                <div className="grid grid-cols-2 gap-[8px]">
                  <div className="bg-gray-50 rounded-[10px] p-[12px]">
                    <span className="text-[10px] text-gray-400 block mb-[4px]">Role</span>
                    <select
                      value={selectedUser.role}
                      disabled={updatingUser}
                      onChange={(e) => updateUser("role", e.target.value)}
                      aria-label="User role"
                      className="w-full h-[30px] rounded-[8px] border border-gray-200 bg-white px-[8px] text-[12px] font-medium text-[#0A0F1C] focus:outline-none focus:ring-2 focus:ring-[#1B2A4A]/20 disabled:opacity-50 transition-all"
                    >
                      <option value="user">User</option>
                      <option value="admin">Admin</option>
                    </select>
                  </div>
                  <div className="bg-gray-50 rounded-[10px] p-[12px]">
                    <span className="text-[10px] text-gray-400 block mb-[4px]">Plan</span>
                    <select
                      value={selectedUser.subscription_tier}
                      disabled={updatingUser}
                      onChange={(e) => updateUser("subscription_tier", e.target.value)}
                      aria-label="Subscription plan"
                      className="w-full h-[30px] rounded-[8px] border border-gray-200 bg-white px-[8px] text-[12px] font-medium text-[#0A0F1C] focus:outline-none focus:ring-2 focus:ring-[#1B2A4A]/20 disabled:opacity-50 transition-all"
                    >
                      <option value="free">Free</option>
                      <option value="premium">Premium</option>
                      <option value="elite">Elite</option>
                    </select>
                  </div>
                </div>
                {updatingUser && (
                  <p className="text-[10px] text-gray-400 mt-[8px] flex items-center gap-[6px]">
                    <i className="ri-loader-4-line animate-spin" /> Saving changes…
                  </p>
                )}
                {userUpdateError && (
                  <p className="text-[10px] text-red-600 mt-[8px] flex items-center gap-[6px]">
                    <i className="ri-error-warning-line" /> {userUpdateError}
                  </p>
                )}
              </div>

              {/* Bankroll */}
              <div>
                <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider block mb-[8px]">
                  Bankroll
                </label>
                <div className="bg-gray-50 rounded-[10px] p-[12px]">
                  <span className="text-[20px] font-bold text-[#0A0F1C] font-mono-data">
                    ${(selectedUser.bankroll || 0).toFixed(2)}
                  </span>
                </div>
              </div>

              {/* Dates */}
              <div>
                <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider block mb-[8px]">
                  Activity
                </label>
                <div className="space-y-[6px]">
                  <div className="flex justify-between items-center py-[8px] border-b border-gray-50">
                    <span className="text-[12px] text-gray-500">Joined</span>
                    <span className="text-[12px] font-medium text-[#0A0F1C]">
                      {formatDate(selectedUser.created_at)} at {formatTime(selectedUser.created_at)}
                    </span>
                  </div>
                  <div className="flex justify-between items-center py-[8px] border-b border-gray-50">
                    <span className="text-[12px] text-gray-500">Last Updated</span>
                    <span className="text-[12px] font-medium text-[#0A0F1C]">
                      {formatDate(selectedUser.updated_at)} at {formatTime(selectedUser.updated_at)}
                    </span>
                  </div>
                  {selectedUser.subscription_expires_at && (
                    <div className="flex justify-between items-center py-[8px]">
                      <span className="text-[12px] text-gray-500">Subscription Expires</span>
                      <span className="text-[12px] font-medium text-[#0A0F1C]">
                        {formatDate(selectedUser.subscription_expires_at)}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Notification Preferences */}
              {selectedUser.notification_preferences && (
                <div>
                  <label className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider block mb-[8px]">
                    Notification Preferences
                  </label>
                  <div className="bg-gray-50 rounded-[10px] p-[12px] space-y-[6px]">
                    {Object.entries(selectedUser.notification_preferences).map(([key, val]) => (
                      <div key={key} className="flex justify-between items-center">
                        <span className="text-[11px] text-gray-500 capitalize">
                          {key.replace(/_/g, " ")}
                        </span>
                        <span className={`text-[11px] font-semibold ${val ? "text-green-600" : "text-gray-300"}`}>
                          {val ? "On" : "Off"}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
    </ErrorBoundary>
  );
}
