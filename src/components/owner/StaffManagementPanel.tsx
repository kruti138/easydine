import { formAction as globalFormAction } from '../../lib/async-action';
import { EdButton as GlobalButton } from '../ui/Primitives';
import { confirmAction } from '../ui/ConfirmAction';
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
import { EdBadge, EdButton, EdCard, EdDialog } from '../ui/Primitives';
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

const inputCls =
  'w-full px-3 py-2 rounded-xl bg-white border border-[#E5E7EB] text-xs text-[#202124] placeholder:text-[#8A8D98] focus:outline-none focus:border-[#FC8019]';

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
    <div className="space-y-5">
      {/* Top Action Bar */}
      <EdCard className="p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold text-[#202124] ed-ink flex items-center gap-2">
            <Users className="w-4 h-4 text-[#FC8019]" /> Restaurant Staff &amp; Departments
          </h3>
          <p className="text-xs text-[#686B78] ed-muted mt-0.5">
            Organize Managers, Cashiers, Waiters, Kitchen Staff, and custom departments with role-locked invitations.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <EdButton
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setErrorMsg('');
              setCustomSectionOpen(true);
            }}
          >
            <FolderPlus className="w-3.5 h-3.5 text-[#FC8019]" /> + Add Custom Section
          </EdButton>
          <EdButton type="button" size="sm" onClick={() => openAddForSection()}>
            <UserPlus className="w-3.5 h-3.5" /> Invite / Add Staff
          </EdButton>
        </div>
      </EdCard>

      {/* Quick Custom Section Presets */}
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <span className="text-[#686B78] font-semibold">Quick-add department:</span>
        {[
          { name: 'Head Chef', mappedRole: 'KITCHEN_STAFF' },
          { name: 'Assistant Chef', mappedRole: 'KITCHEN_STAFF' },
          { name: 'Bakery', mappedRole: 'KITCHEN_STAFF' },
          { name: 'Beverage Department', mappedRole: 'KITCHEN_STAFF' },
          { name: 'Supervisor', mappedRole: 'MANAGER' },
          { name: 'Cleaning Staff', mappedRole: 'WAITER' },
        ]
          .filter((p) => !sections.some((s) => s.name.toLowerCase() === p.name.toLowerCase()))
          .map((preset) => (
            <GlobalButton unstyled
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
              className="px-2.5 py-1 rounded-xl bg-white border border-[#E5E7EB] hover:border-[#FC8019] text-[#202124] font-semibold cursor-pointer"
            >
              + {preset.name}
            </GlobalButton>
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
            <EdCard key={sec.id} className="p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[#FFF3E8] border border-[#FC8019]/25 flex items-center justify-center text-[#FC8019] shrink-0">
                    <Icon className="w-5 h-5" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h4 className="text-sm font-bold text-[#202124] ed-ink uppercase tracking-wide">{sec.name}</h4>
                      <EdBadge>{sec.mapped_role}</EdBadge>
                    </div>
                    <p className="text-xs text-[#686B78] ed-muted mt-0.5">{sec.description || `${sec.name} department`}</p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <EdButton type="button" variant="secondary" size="sm" onClick={() => openAddForSection(sec)}>
                    <Plus className="w-3.5 h-3.5" /> Add
                  </EdButton>
                  {sec.is_default !== 1 && (
                    <GlobalButton unstyled
                      type="button"
                      onClick={async () => {
                        if (!await confirmAction({ title: 'Delete staff section?', description: 'This custom section will be removed.', confirmLabel: 'Delete' })) return;
                        await apiFetch(`/api/owner/staff-sections/${sec.id}`, { method: 'DELETE' });
                        notify(`Removed ${sec.name} section`);
                        onRefresh();
                      }}
                      className="p-2 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB] text-[#686B78] hover:text-[#D92D20]"
                      title="Delete Custom Section"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </GlobalButton>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                {sectionMembers.length === 0 && sectionInvites.length === 0 ? (
                  <div className="p-4 rounded-xl bg-[#F9FAFB] border border-dashed border-[#E5E7EB] text-center text-xs text-[#686B78]">
                    No staff assigned to {sec.name} yet.
                  </div>
                ) : (
                  <>
                    {sectionMembers.map((m) => (
                      <div key={m.id} className="ed-surface-subtle p-3 rounded-xl bg-[#F9FAFB] border border-[#E5E7EB] flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-[#202124] ed-ink truncate">{m.name}</span>
                            <EdBadge tone={m.is_active === 1 ? 'green' : 'neutral'}>
                              {m.is_active === 1 ? 'Active' : 'Inactive'}
                            </EdBadge>
                          </div>
                          <div className="text-[11px] text-[#686B78] ed-muted truncate">
                            {m.email} {m.phone ? `· ${m.phone}` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <GlobalButton unstyled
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
                            className="p-1.5 rounded-lg bg-white border border-[#E5E7EB] text-[#686B78] hover:text-[#202124]"
                            title="Edit Staff"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </GlobalButton>
                          <GlobalButton unstyled
                            type="button"
                            onClick={async () => {
                              if (!await confirmAction({ title: 'Remove staff member?', description: 'This person will lose access to the restaurant.', confirmLabel: 'Remove' })) return;
                              await apiFetch(`/api/owner/staff/${m.id}`, { method: 'DELETE' });
                              notify(`Removed ${m.name}`);
                              onRefresh();
                            }}
                            className="p-1.5 rounded-lg bg-white border border-[#E5E7EB] text-[#686B78] hover:text-[#D92D20]"
                            title="Delete Staff"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </GlobalButton>
                        </div>
                      </div>
                    ))}

                    {sectionInvites.map((inv) => (
                      <div key={inv.id} className="p-3 rounded-xl bg-[#FFFBEB] border border-[#B45309]/25 flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <Mail className="w-3.5 h-3.5 text-[#B45309] shrink-0" />
                            <span className="text-xs font-bold text-[#202124] truncate">{inv.full_name}</span>
                            <EdBadge tone="warning">INVITED</EdBadge>
                          </div>
                          <div className="text-[11px] text-[#686B78] truncate">{inv.email}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <GlobalButton unstyled
                            type="button"
                            onClick={() => copyLink(inv.token, inv.id)}
                            className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-[11px] font-semibold text-[#C45100] flex items-center gap-1"
                          >
                            {copiedToken === inv.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            {copiedToken === inv.id ? 'Copied' : 'Copy'}
                          </GlobalButton>
                          <GlobalButton unstyled
                            type="button"
                            className="px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-[11px] font-semibold text-[#202124]"
                            onClick={async () => {
                              try {
                                await apiFetch(`/api/owner/staff/invitations/${inv.id}/resend`, { method: 'POST' });
                                notify('Invitation email queued');
                                onRefresh();
                              } catch (error) {
                                notify(error instanceof Error ? error.message : 'Unable to resend invitation');
                              }
                            }}
                          >
                            Resend
                          </GlobalButton>
                          <GlobalButton unstyled
                            type="button"
                            onClick={async () => {
                              if (!await confirmAction({ title: 'Revoke invitation?', description: 'The invitation link will stop working.', confirmLabel: 'Revoke' })) return;
                              await apiFetch(`/api/owner/staff/invitations/${inv.id}`, { method: 'DELETE' });
                              notify('Invitation revoked');
                              onRefresh();
                            }}
                            className="p-1.5 rounded-lg bg-white border border-[#E5E7EB] text-[#686B78] hover:text-[#D92D20]"
                            title="Revoke Invitation"
                          >
                            <X className="w-3.5 h-3.5" />
                          </GlobalButton>
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </EdCard>
          );
        })}
      </div>

      {/* Add Staff Modal */}
      <EdDialog
        open={addStaffOpen}
        onClose={() => setAddStaffOpen(false)}
        title={addModalSection ? `Add Staff · ${addModalSection.name}` : 'Add Staff Member'}
        maxWidth="max-w-lg"
      >
        <div className="space-y-4">
          {errorMsg && (
            <div role="alert" className="p-3 rounded-xl bg-[#FEF2F2] border border-[#D92D20]/25 text-[#D92D20] text-xs font-medium">
              {errorMsg}
            </div>
          )}

          {lastInviteUrl && (
            <div className="p-4 rounded-2xl bg-[#ECFDF5] border border-[#16803C]/25 space-y-2">
              <div className="text-xs font-bold text-[#15803D] flex items-center gap-1.5">
                <UserCheck className="w-4 h-4" /> Staff Invitation Ready!
              </div>
              <p className="text-[11px] text-[#202124]">
                Share this secure onboarding link with the staff member. Their restaurant and role ({staffForm.role}) are pre-locked.
              </p>
              <div className="flex gap-2">
                <input readOnly value={lastInviteUrl} className="flex-1 px-2.5 py-1.5 rounded-lg bg-white border border-[#E5E7EB] text-[11px] font-mono text-[#202124]" />
                <EdButton type="button" size="sm" variant="success" onClick={() => copyLink(lastInviteUrl, 'new')}>
                  {copiedToken === 'new' ? 'Copied!' : 'Copy'}
                </EdButton>
              </div>
            </div>
          )}

          <form onSubmit={globalFormAction(handleSubmitStaff)} className="space-y-3.5">
            <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#F7F8FA] border border-[#E5E7EB]">
              <GlobalButton unstyled
                type="button"
                onClick={() => setStaffForm((p) => ({ ...p, mode: 'INVITE' }))}
                className={`py-2 rounded-lg text-xs font-bold cursor-pointer ${
                  staffForm.mode === 'INVITE' ? 'bg-[#FC8019] text-white' : 'text-[#686B78]'
                }`}
              >
                Send Staff Invitation
              </GlobalButton>
              <GlobalButton unstyled
                type="button"
                onClick={() => setStaffForm((p) => ({ ...p, mode: 'DIRECT' }))}
                className={`py-2 rounded-lg text-xs font-bold cursor-pointer ${
                  staffForm.mode === 'DIRECT' ? 'bg-[#FC8019] text-white' : 'text-[#686B78]'
                }`}
              >
                Create with Password
              </GlobalButton>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Full Name</label>
                <input required value={staffForm.fullName} onChange={(e) => setStaffForm((p) => ({ ...p, fullName: e.target.value }))} placeholder="e.g. Rohan Verma" className={inputCls} />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Phone Number</label>
                <input value={staffForm.phone} onChange={(e) => setStaffForm((p) => ({ ...p, phone: e.target.value }))} placeholder="+91 98250 00000" className={inputCls} />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1">Email Address</label>
              <input type="email" required value={staffForm.email} onChange={(e) => setStaffForm((p) => ({ ...p, email: e.target.value }))} placeholder="staff@restaurant.com" className={inputCls} />
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Department / Section</label>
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
                  className={inputCls}
                >
                  {sections.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">System Role</label>
                <select value={staffForm.role} onChange={(e) => setStaffForm((p) => ({ ...p, role: e.target.value as any }))} className={inputCls}>
                  <option value="MANAGER">MANAGER</option>
                  <option value="CASHIER">CASHIER</option>
                  <option value="WAITER">WAITER</option>
                  <option value="KITCHEN_STAFF">KITCHEN_STAFF</option>
                </select>
              </div>
            </div>

            {staffForm.mode === 'DIRECT' && (
              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-1">Initial Password (min 12 chars)</label>
                <input type="password" required minLength={12} value={staffForm.password} onChange={(e) => setStaffForm((p) => ({ ...p, password: e.target.value }))} placeholder="Create staff password" className={inputCls} />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1.5">Permissions</label>
              <div className="flex flex-wrap gap-1.5">
                {AVAILABLE_PERMISSIONS.map((perm) => {
                  const checked = staffForm.permissions.includes(perm.id);
                  return (
                    <GlobalButton unstyled
                      key={perm.id}
                      type="button"
                      onClick={() =>
                        setStaffForm((p) => ({
                          ...p,
                          permissions: checked ? p.permissions.filter((x) => x !== perm.id) : [...p.permissions, perm.id],
                        }))
                      }
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border cursor-pointer ${
                        checked ? 'bg-[#FFF3E8] border-[#FC8019] text-[#C45100]' : 'bg-[#F7F8FA] border-[#E5E7EB] text-[#686B78]'
                      }`}
                    >
                      {perm.label}
                    </GlobalButton>
                  );
                })}
              </div>
            </div>

            <EdButton type="submit" className="w-full" size="lg">
              {staffForm.mode === 'INVITE' ? 'Generate & Send Invitation' : 'Create Staff Account'}
            </EdButton>
          </form>
        </div>
      </EdDialog>

      {/* Custom Section Modal */}
      <EdDialog
        open={customSectionOpen}
        onClose={() => setCustomSectionOpen(false)}
        title="Create Custom Staff Section"
        maxWidth="max-w-md"
      >
        <form onSubmit={globalFormAction(handleCreateCustomSection)} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-[#202124] mb-1">Section / Department Name</label>
            <input required value={sectionForm.name} onChange={(e) => setSectionForm((p) => ({ ...p, name: e.target.value }))} placeholder="e.g. Head Chef, Bakery, Cleaning Staff" className={inputCls} />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#202124] mb-1">Dashboard Access Level</label>
            <select value={sectionForm.mappedRole} onChange={(e) => setSectionForm((p) => ({ ...p, mappedRole: e.target.value as any }))} className={inputCls}>
              <option value="KITCHEN_STAFF">Kitchen Workspace (Chefs, Bakery, Beverage)</option>
              <option value="WAITER">Waiter Workspace (Floor, Cleaning)</option>
              <option value="CASHIER">Cashier Workspace (Billing &amp; POS)</option>
              <option value="MANAGER">Manager Workspace (Supervisors)</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#202124] mb-1">Description</label>
            <input value={sectionForm.description} onChange={(e) => setSectionForm((p) => ({ ...p, description: e.target.value }))} placeholder="Department responsibilities..." className={inputCls} />
          </div>
          <EdButton type="submit" className="w-full">Create Section</EdButton>
        </form>
      </EdDialog>

      {/* Edit Staff Member Modal */}
      <EdDialog
        open={Boolean(editingMember)}
        onClose={() => setEditingMember(null)}
        title="Edit Staff Assignment"
        maxWidth="max-w-md"
      >
        <form onSubmit={globalFormAction(handleSaveEdit)} className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-[#202124] mb-1">Full Name</label>
            <input required value={editForm.name} onChange={(e) => setEditForm((p) => ({ ...p, name: e.target.value }))} className={inputCls} />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[#202124] mb-1">Phone</label>
            <input value={editForm.phone} onChange={(e) => setEditForm((p) => ({ ...p, phone: e.target.value }))} className={inputCls} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1">Section</label>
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
                className={inputCls}
              >
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#202124] mb-1">Role</label>
              <select value={editForm.role} onChange={(e) => setEditForm((p) => ({ ...p, role: e.target.value }))} className={inputCls}>
                <option value="MANAGER">MANAGER</option>
                <option value="CASHIER">CASHIER</option>
                <option value="WAITER">WAITER</option>
                <option value="KITCHEN_STAFF">KITCHEN_STAFF</option>
              </select>
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-[#202124]">
            <input type="checkbox" checked={editForm.isActive} onChange={(e) => setEditForm((p) => ({ ...p, isActive: e.target.checked }))} className="accent-[#FC8019]" />
            Account Active
          </label>
          <EdButton type="submit" className="w-full">Save Changes</EdButton>
        </form>
      </EdDialog>
    </div>
  );
}
