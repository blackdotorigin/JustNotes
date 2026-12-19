import React, { useCallback, useEffect, useState } from "react";
import { RefreshCw, Shield, ShieldCheck, UserCheck, UserX, X } from "lucide-react";
import {
  fetchAdminStats,
  fetchAdminUsers,
  updateAdminUserRole,
  updateAdminUserStatus
} from "../api";
import type { AdminStats, AdminUserRow, AuthUser, UserRole } from "../types";

interface AdminModalProps {
  currentUser: AuthUser;
  onClose: () => void;
}

export const AdminModal: React.FC<AdminModalProps> = ({ currentUser, onClose }) => {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, u] = await Promise.all([fetchAdminStats(), fetchAdminUsers()]);
      setStats(s);
      setUsers(u);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load admin console");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleToggleRole = async (row: AdminUserRow) => {
    const nextRole: UserRole = row.role === "admin" ? "user" : "admin";
    setBusyId(row.id);
    setError(null);
    try {
      await updateAdminUserRole(row.id, nextRole);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Role update failed");
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleActive = async (row: AdminUserRow) => {
    setBusyId(row.id);
    setError(null);
    try {
      await updateAdminUserStatus(row.id, !row.is_active);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Status update failed");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card admin-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <ShieldCheck size={20} color="var(--md-primary)" />
            <h3>Workspace RBAC &amp; Users</h3>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <button type="button" className="icon-btn" onClick={() => void load()} title="Refresh">
              <RefreshCw size={14} className={loading ? "spin" : ""} />
            </button>
            <button type="button" className="icon-btn" onClick={onClose} title="Close">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="admin-body">
          {error && <div className="auth-error">{error}</div>}

          {stats && (
            <div className="admin-stats-grid">
              <div className="admin-stat">
                <span>Users</span>
                <strong>{stats.active_users} / {stats.total_users}</strong>
              </div>
              <div className="admin-stat">
                <span>Private Notes &amp; Packs</span>
                <strong>{stats.total_packs}</strong>
              </div>
              <div className="admin-stat">
                <span>Pipeline Jobs</span>
                <strong>{stats.total_jobs}</strong>
              </div>
              <div className="admin-stat">
                <span>Running / Queued</span>
                <strong>{stats.running_jobs} / {stats.queued_jobs}</strong>
              </div>
            </div>
          )}

          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Role</th>
                  <th>Notes</th>
                  <th>Jobs</th>
                  <th>Status</th>
                  <th style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {loading && users.length === 0 ? (
                  <tr>
                    <td colSpan={6} style={{ textAlign: "center", padding: 24, color: "var(--ink-muted)" }}>
                      Loading users...
                    </td>
                  </tr>
                ) : (
                  users.map((u) => {
                    const isSelf = u.id === currentUser.id;
                    const busy = busyId === u.id;
                    return (
                      <tr key={u.id}>
                        <td>
                          <div className="admin-user-cell">
                            <strong>
                              {u.display_name} {isSelf && <span className="admin-you">you</span>}
                            </strong>
                            <span>{u.email}</span>
                          </div>
                        </td>
                        <td>
                          <span className={`role-pill ${u.role === "admin" ? "admin" : "user"}`}>
                            {u.role === "admin" ? <ShieldCheck size={11} /> : <Shield size={11} />}
                            {u.role}
                          </span>
                        </td>
                        <td>{u.pack_count}</td>
                        <td>{u.job_count}</td>
                        <td>
                          <span className={`status-pill ${u.is_active ? "ok" : "off"}`}>
                            {u.is_active ? "Active" : "Disabled"}
                          </span>
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <div className="admin-actions">
                            <button
                              type="button"
                              className="admin-act-btn"
                              disabled={busy}
                              onClick={() => void handleToggleRole(u)}
                              title={u.role === "admin" ? "Demote to user" : "Promote to admin"}
                            >
                              {u.role === "admin" ? "Make User" : "Make Admin"}
                            </button>
                            <button
                              type="button"
                              className={`admin-act-btn ${u.is_active ? "danger" : "ok"}`}
                              disabled={busy || isSelf}
                              onClick={() => void handleToggleActive(u)}
                              title={
                                isSelf
                                  ? "Cannot deactivate yourself"
                                  : u.is_active
                                  ? "Deactivate account"
                                  : "Reactivate account"
                              }
                            >
                              {u.is_active ? <UserX size={13} /> : <UserCheck size={13} />}
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <p className="admin-note">
            Note contents remain strictly isolated per user even in the Admin console; admins manage
            roles, access status, and aggregate counts only.
          </p>
        </div>
      </div>
    </div>
  );
};
