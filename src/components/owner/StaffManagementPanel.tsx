import {
  Check,
  ChefHat,
  Copy,
  CreditCard,
  Edit2,
  FolderPlus,
  HandPlatter,
  Mail,
  Plus,
  Shield,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { apiFetch } from '../../lib/api';

export interface StaffSection {
  id: string;
  name: string;
  mapped_role: 'MANAGER' | 'CASHIER' | 'WAITER' | 'KITCHEN_STAFF';
  description: string;
  is_default: number;
}

export interface StaffMember {
  id: string;
  name: string;
  email: string;
  phone: string;
  role: string;
  section_id?: string | null;
  department_name?: string;
  permissions?: string[];
  is_active: number;
}

export interface StaffInvitation {
  id: string;
  full_name: string;
  email: string;
  phone: string;
  role: string;
  section_id?: string | null;
  department_name: string;
  permissions: string[];
  token: string;
  status: string;
  expires_at: string;
}

interface StaffManagementPanelProps {
  staff: StaffMember[];
  sections: StaffSection[];
  invitations: StaffInvitation[];
  onRefresh: () => void;
  onNotify?: (msg: string) => void;
}

const AVAILABLE_PERMISSIONS = [
  { id: 'ORDERS_VIEW', label: 'View Orders' },
  { id: 'ORDERS_MANAGE', label: 'Manage Orders' },
  { id: 'TABLES_MANAGE', label: 'Manage Tables' },
  { id: 'BILLING_SETTLE', label: 'Billing & Payments' },
  { id: 'MENU_EDIT', label: 'Edit Menu' },
  { id: 'INVENTORY_VIEW', label: 'View Inventory' },
  { id: 'STAFF_VIEW', label: 'View Staff Roster' },
];

const ROLE_ICON: Record<string, any> = {
  MANAGER: Shield,
  CASHIER: CreditCard,
  WAITER: HandPlatter,
  KITCHEN_STAFF: ChefHat,
};

export function StaffManagementPanel({
  staff,
  sections,
  invitations,
  onRefresh,
  onNotify,
}: StaffManagementPanelProps) {
  const [addModalSection, setAddModalSection] = useState<StaffSection | null>(null);
  const [addStaffOpen, setAddStaffOpen] = useState(false);
  const [customSectionOpen, setCustomSectionOpen] = useState(false);
  const [editingMember, setEditingMember] = useState<StaffMember | null>(null);
  const [lastInviteUrl, setLastInviteUrl] = useState('');
  const [copiedToken, setCopiedToken] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [staffForm, setStaffForm] = useState({
    fullName: '',
    email: '',
    phone: '',
    role: 'WAITER' as 'MANAGER' | 'CASHIER' | 'WAITER' | 'KITCHEN_STAFF',
    sectionId: '',
    departmentName: '',
    permissions: ['ORDERS_VIEW'] as string[],
    mode: 'INVITE' as 'INVITE' | 'DIRECT',
    password: '',
  });

  const [sectionForm, setSectionForm] = useState({
    name: '',
    mappedRole: 'KITCHEN_STAFF' as 'MANAGER' | 'CASHIER' | 'WAITER' | 'KITCHEN_STAFF',
    description: '',
  });

  const [editForm, setEditForm] = useState({
    name: '',
    phone: '',
    role: 'WAITER',
    sectionId: '',
    departmentName: '',
    permissions: [] as string[],
    isActive: true,
  });

  const notify = (msg: string) => {
    if (onNotify) onNotify(msg);
  };

  const openAddForSection = (sec?: StaffSection) => {
    const targetSec = sec || sections[0];
    setErrorMsg('');
    setLastInviteUrl('');
    setAddModalSection(targetSec || null);
    setStaffForm({
      fullName: '',
      email: '',
      phone: '',
      role: (targetSec?.mapped_role as any) || 'WAITER',
      sectionId: targetSec?.id || '',
      departmentName: targetSec?.name || '',
      permissions:
        targetSec?.mapped_role === 'CASHIER'
          ? ['ORDERS_VIEW', 'BILLING_SETTLE']
          : targetSec?.mapped_role === 'MANAGER'
          ? ['ORDERS_VIEW', 'ORDERS_MANAGE', 'TABLES_MANAGE', 'INVENTORY_VIEW', 'STAFF_VIEW']
          : ['ORDERS_VIEW', 'ORDERS_MANAGE'],
      mode: 'INVITE',
      password: '',
    });
    setAddStaffOpen(true);
  };

  const handleSubmitStaff = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      const selectedSection = sections.find((s) => s.id === staffForm.sectionId);
      const deptName = staffForm.departmentName || selectedSection?.name || staffForm.role;

      if (staffForm.mode === 'INVITE') {
        const res = await apiFetch<{ invitation: StaffInvitation; inviteUrl: string }>('/api/owner/staff/invite', {
          method: 'POST',
          body: JSON.stringify({
            fullName: staffForm.fullName,
            email: staffForm.email,
            phone: staffForm.phone,
            role: staffForm.role,
            sectionId: staffForm.sectionId || null,
            departmentName: deptName,
            permissions: staffForm.permissions,
          }),
        });
        setLastInviteUrl(res.inviteUrl);
        notify(`Invitation sent to ${staffForm.email}`);
        onRefresh();
      } else {
        await apiFetch('/api/owner/staff', {
          method: 'POST',
          body: JSON.stringify({
            name: staffForm.fullName,
            email: staffForm.email,
            phone: staffForm.phone,
            password: staffForm.password,
            role: staffForm.role,
            sectionId: staffForm.sectionId || null,
            departmentName: deptName,
            permissions: staffForm.permissions,
          }),
        });
        setAddStaffOpen(false);
        notify(`Staff account created for ${staffForm.fullName}`);
        onRefresh();
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Unable to save staff member');
    }
  };

  const handleCreateCustomSection = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    try {
      await apiFetch('/api/owner/staff-sections', {
        method: 'POST',
        body: JSON.stringify(sectionForm),
      });
      setSectionForm({ name: '', mappedRole: 'KITCHEN_STAFF', description: '' });
      setCustomSectionOpen(false);
      notify('Custom staff section created');
      onRefresh();
    } catch (err: any) {
      setErrorMsg(err.message || 'Unable to create custom section');
    }
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingMember) return;
    await apiFetch(`/api/owner/staff/${editingMember.id}`, {
      method: 'PATCH',
      body: JSON.stringify(editForm),
    });
    setEditingMember(null);
    notify('Staff assignment updated');
    onRefresh();
  };

  const copyLink = (urlOrToken: string, id: string) => {
    const fullUrl = urlOrToken.startsWith('http') ? urlOrToken : `${window.location.origin}/invite/${urlOrToken}`;
    navigator.clipboard?.writeText(fullUrl).catch(() => {});
    setCopiedToken(id);
    setTimeout(() => setCopiedToken(''), 2000);
  };

  const staffWithoutOwner = staff.filter((s) => s.role !== 'OWNER');
  const pendingInvites = invitations.filter((i) => i.status === 'PENDING');

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-zinc-900 border border-zinc-800 rounded-2xl p-4">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <Users className="w-4 h-4 text-orange-400" /> Restaurant Staff &amp; Departments
          </h3>
          <p className="text-xs text-zinc-400 mt-0.5">
            Organize Managers, Cashiers, Waiters, Kitchen Staff, and custom departments with role-locked invitations.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              setErrorMsg('');
              setCustomSectionOpen(true);
            }}
            className="px-3.5 py-2 rounded-xl bg-zinc-950 hover:bg-zinc-800 border border-zinc-700 text-xs font-semibold text-zinc-200 flex items-center gap-1.5"
          >
            <FolderPlus className="w-3.5 h-3.5 text-orange-400" /> + Add Custom Section
          </button>
          <button
            type="button"
            onClick={() => openAddForSection()}
            className="px-4 py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 text-xs font-bold flex items-center gap-1.5"
          >
            <UserPlus className="w-3.5 h-3.5" /> Add Staff
          </button>
        </div>
      </div>

      {/* Quick Custom Section Presets */}
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <span className="text-zinc-500">Quick-add custom department:</span>
        {[
          { name: 'Head Chef', mappedRole: 'KITCHEN_STAFF' },
          { name: 'Assistant Chef', mappedRole: 'KITCHEN_STAFF' },
          { name: 'Bakery', mappedRole: 'KITCHEN_STAFF' },
          { name: 'Beverage Department', mappedRole: 'KITCHEN_STAFF' },
          { name: 'Supervisor', mappedRole: 'MANAGER' },
          { name: 'Cleaning Staff', mappedRole: 'WAITER' },
          { name: 'Delivery Department', mappedRole: 'WAITER' },
        ]
          .filter((p) => !sections.some((s) => s.name.toLowerCase() === p.name.toLowerCase()))
          .map((preset) => (
            <button
              key={preset.name}
              type="button"
              onClick={async () => {
                await apiFetch('/api/owner/staff-sections', {
                  method: 'POST',
                  body: JSON.stringify({ name: preset.name, mappedRole: preset.mappedRole, description: `${preset.name} team` }),
                });
                notify(`Added ${preset.name} section`);
                onRefresh();
              }}
              className="px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-orange-500/50 text-zinc-300"
            >
              + {preset.name}
            </button>
          ))}
      </div>

      {/* Staff Sections Grid */}
      <div className="grid md:grid-cols-2 gap-4">
        {sections.map((sec) => {
          const Icon = ROLE_ICON[sec.mapped_role] || Users;
          const sectionMembers = staffWithoutOwner.filter((m) =>
            m.section_id ? m.section_id === sec.id : m.role === sec.mapped_role && sec.is_default === 1
          );
          const sectionInvites = pendingInvites.filter((inv) =>
            inv.section_id ? inv.section_id === sec.id : inv.role === sec.mapped_role && sec.is_default === 1
          );

          return (
            <div key={sec.id} className="bg-zinc-900 border border-zinc-800 rounded-2xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-orange-500/10 border border-orange-500/30 flex items-center justify-center text-orange-400">
                    <Icon className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h4 className="text-sm font-bold text-white uppercase tracking-wide">{sec.name}</h4>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-400">
                        {sec.mapped_role}
                      </span>
                    </div>
                    <p className="text-xs text-zinc-400">{sec.description || `${sec.name} department`}</p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openAddForSection(sec)}
                    className="px-3 py-1.5 rounded-xl bg-orange-500/15 hover:bg-orange-500/25 border border-orange-500/40 text-orange-300 text-xs font-semibold flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add {sec.name}
                  </button>
                  {sec.is_default !== 1 && (
                    <button
                      type="button"
                      onClick={async () => {
                        await apiFetch(`/api/owner/staff-sections/${sec.id}`, { method: 'DELETE' });
                        notify(`Removed ${sec.name} section`);
                        onRefresh();
                      }}
                      className="p-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-500 hover:text-rose-400"
                      title="Delete Custom Section"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Active Staff Members in Section */}
              <div className="space-y-2">
                {sectionMembers.length === 0 && sectionInvites.length === 0 ? (
                  <div className="p-4 rounded-xl bg-zinc-950/60 border border-dashed border-zinc-800 text-center text-xs text-zinc-500">
                    No staff assigned to {sec.name} yet.
                  </div>
                ) : (
                  <>
                    {sectionMembers.map((m) => (
                      <div
                        key={m.id}
                        className="p-3 rounded-xl bg-zinc-950 border border-zinc-800 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-white truncate">{m.name}</span>
                            <span
                              className={`text-[10px] px-1.5 py-0.5 rounded font-mono ${
                                m.is_active === 1 ? 'bg-emerald-500/15 text-emerald-300' : 'bg-zinc-800 text-zinc-400'
                              }`}
                            >
                              {m.is_active === 1 ? 'Active' : 'Inactive'}
                            </span>
                          </div>
                          <div className="text-[11px] text-zinc-400 truncate">
                            {m.email} {m.phone ? `· ${m.phone}` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingMember(m);
                              setEditForm({
                                name: m.name,
                                phone: m.phone || '',
                                role: m.role,
                                sectionId: m.section_id || sec.id,
                                departmentName: m.department_name || sec.name,
                                permissions: m.permissions || [],
                                isActive: m.is_active === 1,
                              });
                            }}
                            className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white"
                            title="Edit Staff"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await apiFetch(`/api/owner/staff/${m.id}`, { method: 'DELETE' });
                              notify(`Removed ${m.name}`);
                              onRefresh();
                            }}
                            className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-500 hover:text-rose-400"
                            title="Delete Staff"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}

                    {sectionInvites.map((inv) => (
                      <div
                        key={inv.id}
                        className="p-3 rounded-xl bg-amber-500/5 border border-amber-500/25 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Mail className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                            <span className="text-xs font-semibold text-white truncate">{inv.full_name}</span>
                            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300">
                              INVITED
                            </span>
                          </div>
                          <div className="text-[11px] text-zinc-400 truncate">{inv.email}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => copyLink(inv.token, inv.id)}
                            className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-[11px] text-orange-300 flex items-center gap-1"
                          >
                            {copiedToken === inv.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            {copiedToken === inv.id ? 'Copied' : 'Copy Invite'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await apiFetch(`/api/owner/staff/invitations/${inv.id}`, { method: 'DELETE' });
                              notify('Invitation revoked');
                              onRefresh();
                            }}
                            className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-500 hover:text-rose-400"
                            title="Revoke Invitation"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Add Staff Modal */}
      {addStaffOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-3xl w-full max-w-lg p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-white flex items-center gap-2">
                <UserPlus className="w-5 h-5 text-orange-400" />
                {addModalSection ? `Add Staff · ${addModalSection.name}` : 'Add Staff Member'}
              </h3>
              <button onClick={() => setAddStaffOpen(false)} className="text-zinc-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>

            {errorMsg && (
              <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-300 text-xs">{errorMsg}</div>
            )}

            {lastInviteUrl && (
              <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 space-y-2">
                <div className="text-xs font-bold text-emerald-300 flex items-center gap-1.5">
                  <UserCheck className="w-4 h-4" /> Staff Invitation Ready!
                </div>
                <p className="text-[11px] text-zinc-300">
                  Share this secure onboarding link with the staff member. Their restaurant and role ({staffForm.role}) are pre-locked.
                </p>
                <div className="flex gap-2">
                  <input
                    readOnly
                    value={lastInviteUrl}
                    className="flex-1 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] font-mono text-zinc-200"
                  />
                  <button
                    type="button"
                    onClick={() => copyLink(lastInviteUrl, 'new')}
                    className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold"
                  >
                    {copiedToken === 'new' ? 'Copied!' : 'Copy'}
                  </button>
                </div>
              </div>
            )}

            <form onSubmit={handleSubmitStaff} className="space-y-3.5">
              <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-zinc-950 border border-zinc-800">
                <button
                  type="button"
                  onClick={() => setStaffForm((p) => ({ ...p, mode: 'INVITE' }))}
                  className={`py-2 rounded-lg text-xs font-semibold ${
                    staffForm.mode === 'INVITE' ? 'bg-orange-500 text-zinc-950' : 'text-zinc-400'
                  }`}
                >
                  Send Staff Invitation
                </button>
                <button
                  type="button"
                  onClick={() => setStaffForm((p) => ({ ...p, mode: 'DIRECT' }))}
                  className={`py-2 rounded-lg text-xs font-semibold ${
                    staffForm.mode === 'DIRECT' ? 'bg-orange-500 text-zinc-950' : 'text-zinc-400'
                  }`}
                >
                  Create with Password
                </button>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Full Name</label>
                  <input
                    required
                    value={staffForm.fullName}
                    onChange={(e) => setStaffForm((p) => ({ ...p, fullName: e.target.value }))}
                    placeholder="e.g. Rohan Verma"
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Phone Number</label>
                  <input
                    value={staffForm.phone}
                    onChange={(e) => setStaffForm((p) => ({ ...p, phone: e.target.value }))}
                    placeholder="+91 98250 00000"
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs text-zinc-400 mb-1">Email Address</label>
                <input
                  type="email"
                  required
                  value={staffForm.email}
                  onChange={(e) => setStaffForm((p) => ({ ...p, email: e.target.value }))}
                  placeholder="staff@restaurant.com"
                  className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                />
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Department / Section</label>
                  <select
                    value={staffForm.sectionId}
                    onChange={(e) => {
                      const sec = sections.find((s) => s.id === e.target.value);
                      setStaffForm((p) => ({
                        ...p,
                        sectionId: e.target.value,
                        departmentName: sec?.name || p.departmentName,
                        role: (sec?.mapped_role as any) || p.role,
                      }));
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  >
                    {sections.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">System Role</label>
                  <select
                    value={staffForm.role}
                    onChange={(e) => setStaffForm((p) => ({ ...p, role: e.target.value as any }))}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  >
                    <option value="MANAGER">MANAGER</option>
                    <option value="CASHIER">CASHIER</option>
                    <option value="WAITER">WAITER</option>
                    <option value="KITCHEN_STAFF">KITCHEN_STAFF</option>
                  </select>
                </div>
              </div>

              {staffForm.mode === 'DIRECT' && (
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Initial Password (min 6 chars)</label>
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={staffForm.password}
                    onChange={(e) => setStaffForm((p) => ({ ...p, password: e.target.value }))}
                    placeholder="Create staff password"
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs text-zinc-400 mb-1.5">Permissions</label>
                <div className="flex flex-wrap gap-1.5">
                  {AVAILABLE_PERMISSIONS.map((perm) => {
                    const checked = staffForm.permissions.includes(perm.id);
                    return (
                      <button
                        key={perm.id}
                        type="button"
                        onClick={() =>
                          setStaffForm((p) => ({
                            ...p,
                            permissions: checked
                              ? p.permissions.filter((x) => x !== perm.id)
                              : [...p.permissions, perm.id],
                          }))
                        }
                        className={`px-2.5 py-1 rounded-lg text-[11px] border ${
                          checked
                            ? 'bg-orange-500/15 border-orange-500 text-orange-300'
                            : 'bg-zinc-950 border-zinc-800 text-zinc-400'
                        }`}
                      >
                        {perm.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <button
                type="submit"
                className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-400 text-zinc-950 font-bold text-xs"
              >
                {staffForm.mode === 'INVITE' ? 'Generate & Send Invitation' : 'Create Staff Account'}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Custom Section Modal */}
      {customSectionOpen && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-3xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Create Custom Staff Section</h3>
              <button onClick={() => setCustomSectionOpen(false)} className="text-zinc-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateCustomSection} className="space-y-3">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Section / Department Name</label>
                <input
                  required
                  value={sectionForm.name}
                  onChange={(e) => setSectionForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="e.g. Head Chef, Bakery, Cleaning Staff"
                  className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Dashboard Access Level</label>
                <select
                  value={sectionForm.mappedRole}
                  onChange={(e) => setSectionForm((p) => ({ ...p, mappedRole: e.target.value as any }))}
                  className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                >
                  <option value="KITCHEN_STAFF">Kitchen Workspace (Chefs, Bakery, Beverage)</option>
                  <option value="WAITER">Waiter Workspace (Floor, Cleaning, Delivery)</option>
                  <option value="CASHIER">Cashier Workspace (Billing &amp; POS)</option>
                  <option value="MANAGER">Manager Workspace (Supervisors)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Description</label>
                <input
                  value={sectionForm.description}
                  onChange={(e) => setSectionForm((p) => ({ ...p, description: e.target.value }))}
                  placeholder="Department responsibilities..."
                  className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                />
              </div>
              <button type="submit" className="w-full py-2.5 rounded-xl bg-orange-500 text-zinc-950 font-bold text-xs">
                Create Section
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Edit Staff Member Modal */}
      {editingMember && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-zinc-900 border border-zinc-800 rounded-3xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-white">Edit Staff Assignment</h3>
              <button onClick={() => setEditingMember(null)} className="text-zinc-400 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveEdit} className="space-y-3">
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Full Name</label>
                <input
                  required
                  value={editForm.name}
                  onChange={(e) => setEditForm((p) => ({ ...p, name: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-zinc-400 mb-1">Phone</label>
                <input
                  value={editForm.phone}
                  onChange={(e) => setEditForm((p) => ({ ...p, phone: e.target.value }))}
                  className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Section</label>
                  <select
                    value={editForm.sectionId}
                    onChange={(e) => {
                      const sec = sections.find((s) => s.id === e.target.value);
                      setEditForm((p) => ({
                        ...p,
                        sectionId: e.target.value,
                        departmentName: sec?.name || p.departmentName,
                        role: sec?.mapped_role || p.role,
                      }));
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  >
                    {sections.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-zinc-400 mb-1">Role</label>
                  <select
                    value={editForm.role}
                    onChange={(e) => setEditForm((p) => ({ ...p, role: e.target.value }))}
                    className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white"
                  >
                    <option value="MANAGER">MANAGER</option>
                    <option value="CASHIER">CASHIER</option>
                    <option value="WAITER">WAITER</option>
                    <option value="KITCHEN_STAFF">KITCHEN_STAFF</option>
                  </select>
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={editForm.isActive}
                  onChange={(e) => setEditForm((p) => ({ ...p, isActive: e.target.checked }))}
                />
                Account Active
              </label>
              <button type="submit" className="w-full py-2.5 rounded-xl bg-orange-500 text-zinc-950 font-bold text-xs">
                Save Changes
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
