import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Boxes,
  Building2,
  CheckCircle2,
  ClipboardCheck,
  Cog,
  DollarSign,
  Factory,
  GitBranch,
  Plus,
  Save,
  Shield,
  Sparkles,
  Trash2,
  Users,
} from 'lucide-react';
import { apiRequest } from '../lib/api';

interface StageItem {
  code: string;
  name: string;
  position: number;
  departmentCode: string;
  departmentName: string;
  slaHours: number;
  required: boolean;
  needsQc: boolean;
  requiresApproval: boolean;
}

interface DepartmentItem {
  name: string;
  code: string;
  unitCode: string;
  workerCount: number;
  supervisorName: string;
  supervisorContact: string;
  dailyCapacityUnits: number;
}

interface MachineItem {
  name: string;
  code: string;
  departmentCode: string;
  quantity: number;
  capacity: string;
}

interface ShiftItem {
  name: string;
  startTime: string;
  endTime: string;
}

interface MaterialItem {
  sku: string;
  name: string;
  category: string;
  unitOfMeasurement: string;
  currentStock: number;
  minimumThreshold: number;
  storageLocation: string;
  supplierName: string;
  supplierContact: string;
}

interface InviteItem {
  email: string;
  fullName: string;
  roleName: string;
}

interface Props {
  orgId: string | null;
  userEmail: string;
  initialState?: any;
  onCompleted: (orgId: string) => Promise<void> | void;
  onCancelEdit?: () => void;
}

const STEP_META = [
  { step: 1, label: 'Welcome', icon: Sparkles },
  { step: 2, label: 'Company Profile', icon: Building2 },
  { step: 3, label: 'Manufacturing', icon: Factory },
  { step: 4, label: 'Workflow', icon: GitBranch },
  { step: 5, label: 'Departments & Machines', icon: Cog },
  { step: 6, label: 'Inventory & Materials', icon: Boxes },
  { step: 7, label: 'Business & Finance', icon: DollarSign },
  { step: 8, label: 'Team & Access', icon: Users },
  { step: 9, label: 'Review & Initialize', icon: ClipboardCheck },
];

const PAYMENT_OPTIONS = ['Bank Transfer', 'UPI', 'Letter of Credit (LC)', 'Card', 'Cash'];
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function toCode(val: string, fallback: string): string {
  const cleaned = val
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return cleaned || fallback;
}

function buildDefaultDraft(templatesData: any, existingOrgName = '') {
  const industries = templatesData?.industries ?? [];
  const apparel = industries.find((i: any) => i.industryKey === 'apparel') ?? industries[0];
  return {
    companyProfile: {
      companyName: existingOrgName,
      legalName: existingOrgName,
      businessType: 'Manufacturer',
      industry: apparel?.industryLabel || 'Apparel & Garments',
      description: '',
      registeredAddress: '',
      factoryAddresses: [
        { name: 'Main Manufacturing Unit', code: 'UNIT-01', address: '', isPrimary: true },
      ],
      country: 'India',
      state: '',
      gstin: '',
      contactEmail: '',
      contactPhone: '',
      employeeCount: 50,
      locationCount: 1,
    },
    manufacturingProfile: {
      industryKey: apparel?.industryKey || 'apparel',
      productsManufactured: '',
      productCategoriesText: '',
      manufacturingModel: 'make_to_order' as 'make_to_order' | 'make_to_stock' | 'both',
      monthlyProductionCapacity: 10000,
      capacityUnit: 'units',
      averageOrderVolume: 500,
      productionUnitDetails: '',
      productionLinesCount: 2,
    },
    workflowConfig: {
      name: apparel?.workflowName || 'Standard Manufacturing Workflow',
      industry: apparel?.industryKey || 'apparel',
      description: apparel?.description || '',
      stages: (apparel?.stages ?? []).map((s: any, i: number) => ({
        code: s.code,
        name: s.name,
        position: i + 1,
        departmentCode: s.departmentCode,
        departmentName: s.departmentName,
        slaHours: s.slaHours ?? 24,
        required: s.required ?? true,
        needsQc: s.needsQc ?? false,
        requiresApproval: s.requiresApproval ?? false,
      })) as StageItem[],
    },
    departmentsWorkforce: {
      departments: (apparel?.suggestedDepartments ?? []).map((d: any) => ({
        name: d.name,
        code: d.code,
        unitCode: 'UNIT-01',
        workerCount: d.defaultWorkers ?? 5,
        supervisorName: '',
        supervisorContact: '',
        dailyCapacityUnits: d.defaultDailyCapacity ?? 500,
      })) as DepartmentItem[],
      machines: [] as MachineItem[],
      shifts: [{ name: 'Day Shift A', startTime: '09:00', endTime: '17:30' }] as ShiftItem[],
      workingDays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
      workingHoursPerDay: 8,
    },
    inventorySetup: {
      categories: ['Raw Material', 'Consumables', 'Trims & Hardware', 'Packaging'],
      materials: [] as MaterialItem[],
    },
    businessConfig: {
      defaultCurrency: 'INR',
      taxSystem: 'GST',
      defaultTaxRatePercent: 12,
      gstin: '',
      invoicePrefix: 'INV-',
      paymentTermsDays: 30,
      acceptedPaymentMethods: ['Bank Transfer', 'UPI'],
      orderNumberFormat: 'ORD-{YYYY}-{SEQ}',
      dispatchPreferences: 'Partial dispatch allowed with manager sign-off',
    },
    teamSetup: {
      invites: [] as InviteItem[],
    },
  };
}

export const OnboardingWizard: React.FC<Props> = ({
  orgId,
  userEmail,
  initialState,
  onCompleted,
  onCancelEdit,
}) => {
  const localDraftKey = `loompulse_onboarding_draft_${userEmail || 'default'}`;

  const [templatesData, setTemplatesData] = useState<any>(initialState?.templates ?? null);
  const [step, setStep] = useState<number>(1);
  const [completedSteps, setCompletedSteps] = useState<number[]>([]);
  const [draft, setDraft] = useState<ReturnType<typeof buildDefaultDraft>>(() =>
    buildDefaultDraft(initialState?.templates, initialState?.organization?.legalName || ''),
  );
  const [confirmed, setConfirmed] = useState(false);
  const [idempotencyKey] = useState(() => `onb-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const [busy, setBusy] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [newCategoryText, setNewCategoryText] = useState('');

  // Load templates & hydrate persisted draft either from backend org state or localStorage
  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        let tpl = initialState?.templates;
        if (!tpl) {
          tpl = await apiRequest('/organizations/onboarding/templates');
        }
        if (!active) return;
        setTemplatesData(tpl);

        const base = buildDefaultDraft(tpl, initialState?.organization?.legalName || '');
        const serverOnboarding = initialState?.onboarding;
        const serverDraft = serverOnboarding?.draft;

        let localParsed: any = null;
        if (!orgId) {
          try {
            const raw = window.localStorage.getItem(localDraftKey);
            if (raw) localParsed = JSON.parse(raw);
          } catch {
            // ignore corrupt localStorage
          }
        }

        const sourceDraft = serverDraft && Object.keys(serverDraft).length > 0 ? serverDraft : localParsed?.draft;
        const restoredStep = serverOnboarding?.currentStep || localParsed?.currentStep || 1;
        const restoredCompleted = serverOnboarding?.completedSteps || localParsed?.completedSteps || [];

        if (sourceDraft) {
          setDraft({
            companyProfile: { ...base.companyProfile, ...(sourceDraft.companyProfile ?? {}) },
            manufacturingProfile: {
              ...base.manufacturingProfile,
              ...(sourceDraft.manufacturingProfile ?? {}),
              productCategoriesText: Array.isArray(sourceDraft.manufacturingProfile?.productCategories)
                ? sourceDraft.manufacturingProfile.productCategories.join(', ')
                : sourceDraft.manufacturingProfile?.productCategoriesText ?? '',
            },
            workflowConfig: {
              ...base.workflowConfig,
              ...(sourceDraft.workflowConfig ?? {}),
              stages: sourceDraft.workflowConfig?.stages?.length
                ? sourceDraft.workflowConfig.stages
                : base.workflowConfig.stages,
            },
            departmentsWorkforce: {
              ...base.departmentsWorkforce,
              ...(sourceDraft.departmentsWorkforce ?? {}),
              departments: sourceDraft.departmentsWorkforce?.departments?.length
                ? sourceDraft.departmentsWorkforce.departments
                : base.departmentsWorkforce.departments,
            },
            inventorySetup: {
              ...base.inventorySetup,
              ...(sourceDraft.inventorySetup ?? {}),
            },
            businessConfig: {
              ...base.businessConfig,
              ...(sourceDraft.businessConfig ?? {}),
            },
            teamSetup: {
              invites: sourceDraft.teamSetup?.invites ?? [],
            },
          });
        } else {
          setDraft(base);
        }
        setStep(Math.min(Math.max(Number(restoredStep) || 1, 1), 9));
        setCompletedSteps(Array.isArray(restoredCompleted) ? restoredCompleted : []);
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : 'Failed to load onboarding templates');
      }
    };
    init();
    return () => {
      active = false;
    };
  }, [orgId, initialState?.organization?.id]);

  const applyIndustryTemplate = (industryKey: string) => {
    const industries: any[] = templatesData?.industries ?? [];
    const tpl = industries.find((i) => i.industryKey === industryKey);
    if (!tpl) return;
    setDraft((prev) => ({
      ...prev,
      companyProfile: { ...prev.companyProfile, industry: tpl.industryLabel },
      manufacturingProfile: {
        ...prev.manufacturingProfile,
        industryKey: tpl.industryKey,
        capacityUnit: tpl.defaultUnitOfMeasure || prev.manufacturingProfile.capacityUnit,
      },
      workflowConfig: {
        name: tpl.workflowName,
        industry: tpl.industryKey,
        description: tpl.description,
        stages: tpl.stages.map((s: any, idx: number) => ({ ...s, position: idx + 1 })),
      },
      departmentsWorkforce: {
        ...prev.departmentsWorkforce,
        departments: tpl.suggestedDepartments.map((d: any) => ({
          name: d.name,
          code: d.code,
          unitCode: prev.companyProfile.factoryAddresses[0]?.code || 'UNIT-01',
          workerCount: d.defaultWorkers ?? 5,
          supervisorName: '',
          supervisorContact: '',
          dailyCapacityUnits: d.defaultDailyCapacity ?? 300,
        })),
      },
    }));
    setNotice(`Loaded ${tpl.industryLabel} configurable workflow and department template.`);
  };

  const buildApiPayload = () => {
    const productCategories = (draft.manufacturingProfile.productCategoriesText || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    return {
      idempotencyKey,
      companyProfile: {
        companyName: draft.companyProfile.companyName.trim(),
        legalName: draft.companyProfile.legalName?.trim() || undefined,
        businessType: draft.companyProfile.businessType || undefined,
        industry: draft.companyProfile.industry || undefined,
        description: draft.companyProfile.description?.trim() || undefined,
        registeredAddress: draft.companyProfile.registeredAddress?.trim() || undefined,
        factoryAddresses: draft.companyProfile.factoryAddresses
          .filter((f) => f.name.trim() && f.address.trim())
          .map((f, idx) => ({
            name: f.name.trim(),
            code: toCode(f.code, `UNIT-${idx + 1}`),
            address: f.address.trim(),
            isPrimary: idx === 0,
          })),
        country: draft.companyProfile.country?.trim() || undefined,
        state: draft.companyProfile.state?.trim() || undefined,
        gstin: draft.companyProfile.gstin?.trim() || undefined,
        contactEmail: draft.companyProfile.contactEmail?.trim() || undefined,
        contactPhone: draft.companyProfile.contactPhone?.trim() || undefined,
        employeeCount: Number(draft.companyProfile.employeeCount) || undefined,
        locationCount: Number(draft.companyProfile.locationCount) || undefined,
      },
      manufacturingProfile: {
        industryKey: draft.manufacturingProfile.industryKey,
        productsManufactured: draft.manufacturingProfile.productsManufactured?.trim() || undefined,
        productCategories,
        manufacturingModel: draft.manufacturingProfile.manufacturingModel,
        monthlyProductionCapacity: Number(draft.manufacturingProfile.monthlyProductionCapacity) || 0,
        capacityUnit: draft.manufacturingProfile.capacityUnit || 'units',
        averageOrderVolume: Number(draft.manufacturingProfile.averageOrderVolume) || 0,
        productionUnitDetails: draft.manufacturingProfile.productionUnitDetails?.trim() || undefined,
        productionLinesCount: Number(draft.manufacturingProfile.productionLinesCount) || 1,
      },
      workflowConfig: {
        name: draft.workflowConfig.name.trim() || 'Primary Production Workflow',
        industry: draft.workflowConfig.industry || draft.manufacturingProfile.industryKey,
        description: draft.workflowConfig.description?.trim() || undefined,
        stages: draft.workflowConfig.stages.map((s, idx) => ({
          name: s.name.trim(),
          code: toCode(s.code || s.name, `STG-${idx + 1}`),
          position: idx + 1,
          departmentCode: s.departmentCode ? toCode(s.departmentCode, 'DEPT') : undefined,
          departmentName: s.departmentName || undefined,
          slaHours: Math.max(1, Number(s.slaHours) || 24),
          required: Boolean(s.required),
          needsQc: Boolean(s.needsQc),
          requiresApproval: Boolean(s.requiresApproval),
        })),
      },
      departmentsWorkforce: {
        departments: draft.departmentsWorkforce.departments
          .filter((d) => d.name.trim())
          .map((d, idx) => ({
            name: d.name.trim(),
            code: toCode(d.code || d.name, `DEPT-${idx + 1}`),
            unitCode: toCode(d.unitCode || 'UNIT-01', 'UNIT-01'),
            workerCount: Math.max(0, Number(d.workerCount) || 0),
            supervisorName: d.supervisorName?.trim() || undefined,
            supervisorContact: d.supervisorContact?.trim() || undefined,
            dailyCapacityUnits: Math.max(1, Number(d.dailyCapacityUnits) || 100),
          })),
        machines: draft.departmentsWorkforce.machines
          .filter((m) => m.name.trim())
          .map((m, idx) => ({
            name: m.name.trim(),
            code: toCode(m.code || m.name, `MCH-${idx + 1}`),
            departmentCode: m.departmentCode ? toCode(m.departmentCode, 'DEPT') : undefined,
            quantity: Math.max(1, Number(m.quantity) || 1),
            capacity: m.capacity?.trim() || undefined,
          })),
        shifts: draft.departmentsWorkforce.shifts.filter((s) => s.name.trim()),
        workingDays: draft.departmentsWorkforce.workingDays,
        workingHoursPerDay: Math.max(1, Math.min(24, Number(draft.departmentsWorkforce.workingHoursPerDay) || 8)),
      },
      inventorySetup: {
        categories: draft.inventorySetup.categories,
        materials: draft.inventorySetup.materials
          .filter((m) => m.name.trim() && m.sku.trim())
          .map((m, idx) => ({
            sku: toCode(m.sku, `MAT-${idx + 1}`),
            name: m.name.trim(),
            category: m.category.trim() || 'Raw Material',
            unitOfMeasurement: m.unitOfMeasurement.trim() || 'units',
            currentStock: Math.max(0, Number(m.currentStock) || 0),
            minimumThreshold: Math.max(0, Number(m.minimumThreshold) || 0),
            storageLocation: m.storageLocation?.trim() || undefined,
            supplierName: m.supplierName?.trim() || undefined,
            supplierContact: m.supplierContact?.trim() || undefined,
          })),
      },
      businessConfig: {
        defaultCurrency: draft.businessConfig.defaultCurrency || 'INR',
        taxSystem: draft.businessConfig.taxSystem || 'GST',
        defaultTaxRatePercent: Number(draft.businessConfig.defaultTaxRatePercent) || 0,
        gstin: draft.businessConfig.gstin?.trim() || draft.companyProfile.gstin?.trim() || undefined,
        invoicePrefix: draft.businessConfig.invoicePrefix?.trim() || 'INV-',
        paymentTermsDays: Math.max(0, Number(draft.businessConfig.paymentTermsDays) || 30),
        acceptedPaymentMethods: draft.businessConfig.acceptedPaymentMethods,
        orderNumberFormat: draft.businessConfig.orderNumberFormat?.trim() || 'ORD-{YYYY}-{SEQ}',
        dispatchPreferences: draft.businessConfig.dispatchPreferences?.trim() || undefined,
      },
      teamSetup: {
        invites: draft.teamSetup.invites
          .filter((i) => i.email.trim() && i.roleName.trim())
          .map((i) => ({
            email: i.email.trim().toLowerCase(),
            fullName: i.fullName?.trim() || undefined,
            roleName: i.roleName,
          })),
      },
    };
  };

  const validateCurrentStep = (): string | null => {
    if (step === 2) {
      if (!draft.companyProfile.companyName.trim()) return 'Company / business name is required.';
      if (!draft.companyProfile.country.trim()) return 'Country is required.';
      if (
        draft.companyProfile.contactEmail.trim() &&
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.companyProfile.contactEmail.trim())
      ) {
        return 'Please enter a valid contact email address (or leave it empty).';
      }
      if (
        draft.companyProfile.gstin.trim() &&
        !/^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/i.test(draft.companyProfile.gstin.trim())
      ) {
        return 'GSTIN format looks invalid (expected 15-character GSTIN, or leave empty).';
      }
    }
    if (step === 3) {
      if (!draft.manufacturingProfile.productsManufactured.trim()) {
        return 'Describe the primary products your factory manufactures.';
      }
    }
    if (step === 4) {
      if (!draft.workflowConfig.name.trim()) return 'Workflow name is required.';
      if (draft.workflowConfig.stages.length === 0) return 'At least 1 production stage is required.';
      for (const s of draft.workflowConfig.stages) {
        if (!s.name.trim()) return 'Every workflow stage must have a stage name.';
      }
    }
    if (step === 5) {
      if (draft.departmentsWorkforce.departments.length === 0) {
        return 'Add at least 1 manufacturing department.';
      }
      for (const d of draft.departmentsWorkforce.departments) {
        if (!d.name.trim()) return 'Every department must have a name.';
      }
    }
    if (step === 6) {
      for (const m of draft.inventorySetup.materials) {
        if ((m.name.trim() && !m.sku.trim()) || (!m.name.trim() && m.sku.trim())) {
          return 'Each material row must specify both SKU/Code and Material Name.';
        }
      }
    }
    if (step === 8) {
      for (const inv of draft.teamSetup.invites) {
        if (inv.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(inv.email.trim())) {
          return `Invalid teammate email address: ${inv.email}`;
        }
      }
    }
    return null;
  };

  const persistDraft = async (nextStepNum: number, nextCompleted: number[], quiet = false) => {
    setSavingDraft(true);
    setError(null);
    const payload = {
      currentStep: nextStepNum,
      completedSteps: nextCompleted,
      companyProfile: draft.companyProfile,
      manufacturingProfile: {
        ...draft.manufacturingProfile,
        productCategories: (draft.manufacturingProfile.productCategoriesText || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      },
      workflowConfig: draft.workflowConfig,
      departmentsWorkforce: draft.departmentsWorkforce,
      inventorySetup: draft.inventorySetup,
      businessConfig: draft.businessConfig,
      teamSetup: draft.teamSetup,
    };

    try {
      if (orgId) {
        await apiRequest(`/organizations/${orgId}/onboarding/draft`, {
          method: 'PUT',
          body: payload,
        });
      } else {
        window.localStorage.setItem(
          localDraftKey,
          JSON.stringify({ currentStep: nextStepNum, completedSteps: nextCompleted, draft }),
        );
      }
      if (!quiet) {
        setNotice(
          orgId
            ? `Progress saved to PostgreSQL (Step ${nextStepNum} of 9). You can safely log out and resume anytime.`
            : `Progress saved locally (Step ${nextStepNum} of 9). Organization records are created upon final Step 9 confirmation.`,
        );
      }
    } catch (e) {
      if (!quiet) setError(e instanceof Error ? e.message : 'Failed to save draft');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleNext = async () => {
    setError(null);
    setNotice(null);
    const errMsg = validateCurrentStep();
    if (errMsg) {
      setError(errMsg);
      return;
    }
    const nextCompleted = [...new Set([...completedSteps, step])].sort((a, b) => a - b);
    const nextStep = Math.min(9, step + 1);
    setCompletedSteps(nextCompleted);
    setStep(nextStep);
    await persistDraft(nextStep, nextCompleted, true);
  };

  const handleSkipOptional = async () => {
    setError(null);
    setNotice(null);
    const nextCompleted = [...new Set([...completedSteps, step])].sort((a, b) => a - b);
    const nextStep = Math.min(9, step + 1);
    setCompletedSteps(nextCompleted);
    setStep(nextStep);
    await persistDraft(nextStep, nextCompleted, true);
  };

  const handleInitialize = async () => {
    setError(null);
    setNotice(null);
    if (!confirmed) {
      setError('Please confirm the workspace setup summary before initializing.');
      return;
    }
    if (!draft.companyProfile.companyName.trim()) {
      setError('Company name is required (Step 2).');
      return;
    }
    setBusy(true);
    try {
      const payload = buildApiPayload();
      const targetUrl = orgId
        ? `/organizations/${orgId}/onboarding/initialize`
        : `/organizations/onboarding/initialize`;
      const res = await apiRequest<{ organizationId: string }>(targetUrl, {
        method: 'POST',
        body: payload,
      });
      window.localStorage.removeItem(localDraftKey);
      await onCompleted(res.organizationId);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Workspace initialization failed');
    } finally {
      setBusy(false);
    }
  };

  const moveStage = (idx: number, delta: number) => {
    const targetIdx = idx + delta;
    if (targetIdx < 0 || targetIdx >= draft.workflowConfig.stages.length) return;
    const copy = [...draft.workflowConfig.stages];
    const [removed] = copy.splice(idx, 1);
    copy.splice(targetIdx, 0, removed);
    setDraft((p) => ({
      ...p,
      workflowConfig: {
        ...p.workflowConfig,
        stages: copy.map((s, i) => ({ ...s, position: i + 1 })),
      },
    }));
  };

  const pct = Math.round((step / 9) * 100);
  const rolesMeta: any[] = templatesData?.roles ?? [];

  return (
    <div style={{ maxWidth: 1120, margin: '0 auto', display: 'grid', gap: 18 }}>
      {/* Header & Progress Stepper */}
      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 12 }}>
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--primary)', textTransform: 'uppercase' }}>
              Enterprise Workspace Onboarding · Step {step} of 9 ({pct}%)
            </div>
            <h2 style={{ margin: '2px 0 0', fontSize: 20 }}>
              {STEP_META.find((m) => m.step === step)?.label}
            </h2>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={() => persistDraft(step, completedSteps, false)} disabled={savingDraft || busy}>
              <Save size={14} /> {savingDraft ? 'Saving...' : 'Save Progress & Resume Later'}
            </button>
            {onCancelEdit && (
              <button type="button" className="btn" onClick={onCancelEdit}>
                Return to Dashboard
              </button>
            )}
          </div>
        </div>

        <div className="progress-track" style={{ marginBottom: 14 }}>
          <div className="progress-fill" style={{ width: `${pct}%`, transition: 'width 0.2s ease' }} />
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {STEP_META.map((m) => {
            const Icon = m.icon;
            const isActive = m.step === step;
            const isDone = completedSteps.includes(m.step);
            const canJump = isDone || m.step <= step || m.step === 9;
            return (
              <button
                key={m.step}
                type="button"
                className={`btn ${isActive ? 'btn-primary' : ''}`}
                disabled={!canJump && !isDone}
                onClick={() => canJump && setStep(m.step)}
                style={{
                  padding: '6px 10px',
                  fontSize: 12,
                  borderColor: isDone && !isActive ? '#86efac' : undefined,
                  background: isDone && !isActive ? '#f0fdf4' : undefined,
                  color: isDone && !isActive ? 'var(--success)' : undefined,
                }}
              >
                <Icon size={13} />
                <span>{m.step}. {m.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {notice && <div className="alert alert-info" style={{ marginBottom: 0 }}>{notice}</div>}
      {error && <div className="alert alert-error" style={{ marginBottom: 0 }}>{error}</div>}

      {/* Step Content */}
      <div className="card" style={{ padding: 24 }}>
        {step === 1 && (
          <div style={{ display: 'grid', gap: 16 }}>
            <h3 style={{ margin: 0, fontSize: 22 }}>Welcome to LoomPulse Ops</h3>
            <p style={{ margin: 0, color: 'var(--muted)', fontSize: 14, maxWidth: 780 }}>
              We will configure your company profile, manufacturing capacity, production stages &amp; quality gates, shop-floor departments &amp; machinery, raw material thresholds, commercial defaults, and team permissions before opening your operational workspace.
            </p>
            <div className="grid-kpi" style={{ marginBottom: 4 }}>
              <div className="card" style={{ background: 'var(--surface-alt)' }}>
                <strong>Any Manufacturing Sector</strong>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                  Ready-to-use workflows for Apparel, Injection Molding, Metal/CNC, Electronics, or custom multi-stage plants.
                </div>
              </div>
              <div className="card" style={{ background: 'var(--surface-alt)' }}>
                <strong>Save Progress Anytime</strong>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                  Save drafts between steps and resume exactly where you stopped without creating duplicate entities.
                </div>
              </div>
              <div className="card" style={{ background: 'var(--surface-alt)' }}>
                <strong>Multi-Tenant RLS Security</strong>
                <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>
                  All records are strictly isolated by organization under PostgreSQL Row-Level Security and approval-gated AI.
                </div>
              </div>
            </div>
            <div>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                Select an optional starting industry template (you can customize everything on later steps):
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {(templatesData?.industries ?? []).map((ind: any) => (
                  <button
                    key={ind.industryKey}
                    type="button"
                    className={`btn ${draft.manufacturingProfile.industryKey === ind.industryKey ? 'btn-primary' : ''}`}
                    onClick={() => applyIndustryTemplate(ind.industryKey)}
                  >
                    {ind.industryLabel}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === 2 && (
          <div style={{ display: 'grid', gap: 16 }}>
            <div>
              <h3 style={{ margin: 0 }}>Company &amp; Factory Locations</h3>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>Fields marked * are required; others are optional.</div>
            </div>
            <div className="grid-2">
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Company / Business Name *
                <input
                  className="input"
                  value={draft.companyProfile.companyName}
                  onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, companyName: e.target.value } }))}
                  placeholder="e.g., Horizon Precision Apparel Pvt Ltd"
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Legal Business Name (Optional)
                <input
                  className="input"
                  value={draft.companyProfile.legalName}
                  onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, legalName: e.target.value } }))}
                  placeholder="Registered entity name"
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Business Type
                <select
                  className="select"
                  value={draft.companyProfile.businessType}
                  onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, businessType: e.target.value } }))}
                  style={{ marginTop: 4 }}
                >
                  <option value="Manufacturer">Own Factory Manufacturer</option>
                  <option value="OEM / Export House">OEM / Export Manufacturer</option>
                  <option value="Contract / Job Work">Contract / Job-Work Producer</option>
                  <option value="Brand + Production">Integrated Brand + Production</option>
                </select>
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Primary Industry
                <input
                  className="input"
                  value={draft.companyProfile.industry}
                  onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, industry: e.target.value } }))}
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Country *
                <input
                  className="input"
                  value={draft.companyProfile.country}
                  onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, country: e.target.value } }))}
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                State / Region
                <input
                  className="input"
                  value={draft.companyProfile.state}
                  onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, state: e.target.value } }))}
                  placeholder="e.g., Tamil Nadu / Maharashtra"
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                GSTIN (Optional)
                <input
                  className="input mono"
                  value={draft.companyProfile.gstin}
                  onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, gstin: e.target.value.toUpperCase() } }))}
                  placeholder="e.g., 27AABCT9999K1Z5"
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Contact Email
                <input
                  className="input"
                  type="email"
                  value={draft.companyProfile.contactEmail}
                  onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, contactEmail: e.target.value } }))}
                  placeholder="ops@company.com"
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Contact Phone
                <input
                  className="input"
                  value={draft.companyProfile.contactPhone}
                  onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, contactPhone: e.target.value } }))}
                  placeholder="+91-..."
                  style={{ marginTop: 4 }}
                />
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Total Employees
                  <input
                    className="input"
                    type="number"
                    min={1}
                    value={draft.companyProfile.employeeCount}
                    onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, employeeCount: Number(e.target.value) } }))}
                    style={{ marginTop: 4 }}
                  />
                </label>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Factory Locations Count
                  <input
                    className="input"
                    type="number"
                    min={1}
                    value={draft.companyProfile.locationCount}
                    onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, locationCount: Number(e.target.value) } }))}
                    style={{ marginTop: 4 }}
                  />
                </label>
              </div>
            </div>

            <label style={{ fontSize: 13, fontWeight: 600 }}>
              Registered Office Address
              <input
                className="input"
                value={draft.companyProfile.registeredAddress}
                onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, registeredAddress: e.target.value } }))}
                placeholder="Street, Industrial Estate, City, ZIP"
                style={{ marginTop: 4 }}
              />
            </label>
            <label style={{ fontSize: 13, fontWeight: 600 }}>
              Company Description (Optional)
              <textarea
                className="textarea"
                rows={2}
                value={draft.companyProfile.description}
                onChange={(e) => setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, description: e.target.value } }))}
                placeholder="Core capabilities, compliance certifications, or export focus"
                style={{ marginTop: 4 }}
              />
            </label>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <strong style={{ fontSize: 14 }}>Factory Address(es) &amp; Units</strong>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    setDraft((p) => ({
                      ...p,
                      companyProfile: {
                        ...p.companyProfile,
                        factoryAddresses: [
                          ...p.companyProfile.factoryAddresses,
                          {
                            name: `Plant Unit ${p.companyProfile.factoryAddresses.length + 1}`,
                            code: `UNIT-0${p.companyProfile.factoryAddresses.length + 1}`,
                            address: '',
                            isPrimary: false,
                          },
                        ],
                      },
                    }))
                  }
                >
                  <Plus size={14} /> Add Factory Location
                </button>
              </div>
              <div style={{ display: 'grid', gap: 8 }}>
                {draft.companyProfile.factoryAddresses.map((fac, idx) => (
                  <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 120px 2fr auto', gap: 8, alignItems: 'center' }}>
                    <input
                      className="input"
                      placeholder="Unit Name"
                      value={fac.name}
                      onChange={(e) => {
                        const list = [...draft.companyProfile.factoryAddresses];
                        list[idx] = { ...list[idx], name: e.target.value };
                        setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, factoryAddresses: list } }));
                      }}
                    />
                    <input
                      className="input mono"
                      placeholder="Code"
                      value={fac.code}
                      onChange={(e) => {
                        const list = [...draft.companyProfile.factoryAddresses];
                        list[idx] = { ...list[idx], code: e.target.value };
                        setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, factoryAddresses: list } }));
                      }}
                    />
                    <input
                      className="input"
                      placeholder="Factory physical address"
                      value={fac.address}
                      onChange={(e) => {
                        const list = [...draft.companyProfile.factoryAddresses];
                        list[idx] = { ...list[idx], address: e.target.value };
                        setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, factoryAddresses: list } }));
                      }}
                    />
                    {draft.companyProfile.factoryAddresses.length > 1 && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          const list = draft.companyProfile.factoryAddresses.filter((_, i) => i !== idx);
                          setDraft((p) => ({ ...p, companyProfile: { ...p.companyProfile, factoryAddresses: list } }));
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {step === 3 && (
          <div style={{ display: 'grid', gap: 16 }}>
            <h3 style={{ margin: 0 }}>Manufacturing Profile</h3>
            <div className="grid-2">
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Manufacturing Industry Template *
                <select
                  className="select"
                  value={draft.manufacturingProfile.industryKey}
                  onChange={(e) => applyIndustryTemplate(e.target.value)}
                  style={{ marginTop: 4 }}
                >
                  {(templatesData?.industries ?? []).map((ind: any) => (
                    <option key={ind.industryKey} value={ind.industryKey}>
                      {ind.industryLabel}
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Manufacturing Model *
                <select
                  className="select"
                  value={draft.manufacturingProfile.manufacturingModel}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      manufacturingProfile: { ...p.manufacturingProfile, manufacturingModel: e.target.value as any },
                    }))
                  }
                  style={{ marginTop: 4 }}
                >
                  <option value="make_to_order">Make to Order (MTO)</option>
                  <option value="make_to_stock">Make to Stock (MTS)</option>
                  <option value="both">Hybrid (Make to Order + Make to Stock)</option>
                </select>
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Products Manufactured *
                <input
                  className="input"
                  value={draft.manufacturingProfile.productsManufactured}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      manufacturingProfile: { ...p.manufacturingProfile, productsManufactured: e.target.value },
                    }))
                  }
                  placeholder="e.g., Knitted Polo Shirts & Fleece Hoodies, OR Automotive Plastic Housings"
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Product Categories (Comma-separated)
                <input
                  className="input"
                  value={draft.manufacturingProfile.productCategoriesText}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      manufacturingProfile: { ...p.manufacturingProfile, productCategoriesText: e.target.value },
                    }))
                  }
                  placeholder="e.g., Knitwear, Outerwear, Sportswear"
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Monthly Production Capacity (Approx.)
                <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                  <input
                    className="input"
                    type="number"
                    min={0}
                    value={draft.manufacturingProfile.monthlyProductionCapacity}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        manufacturingProfile: { ...p.manufacturingProfile, monthlyProductionCapacity: Number(e.target.value) },
                      }))
                    }
                  />
                  <input
                    className="input"
                    style={{ width: 120 }}
                    value={draft.manufacturingProfile.capacityUnit}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        manufacturingProfile: { ...p.manufacturingProfile, capacityUnit: e.target.value },
                      }))
                    }
                    placeholder="units / pcs"
                  />
                </div>
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Avg Order Volume
                  <input
                    className="input"
                    type="number"
                    min={0}
                    value={draft.manufacturingProfile.averageOrderVolume}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        manufacturingProfile: { ...p.manufacturingProfile, averageOrderVolume: Number(e.target.value) },
                      }))
                    }
                    style={{ marginTop: 4 }}
                  />
                </label>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Production Lines
                  <input
                    className="input"
                    type="number"
                    min={1}
                    value={draft.manufacturingProfile.productionLinesCount}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        manufacturingProfile: { ...p.manufacturingProfile, productionLinesCount: Number(e.target.value) },
                      }))
                    }
                    style={{ marginTop: 4 }}
                  />
                </label>
              </div>
            </div>
            <label style={{ fontSize: 13, fontWeight: 600 }}>
              Production Unit &amp; Floor Details (Optional)
              <textarea
                className="textarea"
                rows={2}
                value={draft.manufacturingProfile.productionUnitDetails}
                onChange={(e) =>
                  setDraft((p) => ({
                    ...p,
                    manufacturingProfile: { ...p.manufacturingProfile, productionUnitDetails: e.target.value },
                  }))
                }
                placeholder="Floor layout, cleanroom / heavy bay specifications, QA lab setup"
                style={{ marginTop: 4 }}
              />
            </label>
          </div>
        )}

        {step === 4 && (
          <div style={{ display: 'grid', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <h3 style={{ margin: 0 }}>Production Workflow Configuration</h3>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Add, rename, remove, reorder stages, assign departments, SLAs, QC gates, and stage transition approvals.
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn"
                  onClick={() => applyIndustryTemplate(draft.manufacturingProfile.industryKey)}
                >
                  Reload {draft.manufacturingProfile.industryKey} Template
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() =>
                    setDraft((p) => {
                      const nextIdx = p.workflowConfig.stages.length + 1;
                      return {
                        ...p,
                        workflowConfig: {
                          ...p.workflowConfig,
                          stages: [
                            ...p.workflowConfig.stages,
                            {
                              code: `STAGE_${nextIdx}`,
                              name: `Custom Stage ${nextIdx}`,
                              position: nextIdx,
                              departmentCode: p.departmentsWorkforce.departments[0]?.code || 'PRODUCTION',
                              departmentName: p.departmentsWorkforce.departments[0]?.name || 'Primary Floor',
                              slaHours: 24,
                              required: true,
                              needsQc: false,
                              requiresApproval: false,
                            },
                          ],
                        },
                      };
                    })
                  }
                >
                  <Plus size={14} /> Add Stage
                </button>
              </div>
            </div>

            <div className="grid-2">
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Workflow Name *
                <input
                  className="input"
                  value={draft.workflowConfig.name}
                  onChange={(e) => setDraft((p) => ({ ...p, workflowConfig: { ...p.workflowConfig, name: e.target.value } }))}
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Workflow Description (Optional)
                <input
                  className="input"
                  value={draft.workflowConfig.description}
                  onChange={(e) => setDraft((p) => ({ ...p, workflowConfig: { ...p.workflowConfig, description: e.target.value } }))}
                  style={{ marginTop: 4 }}
                />
              </label>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Stage Name *</th>
                    <th>Code</th>
                    <th>Responsible Department</th>
                    <th>Duration (hrs)</th>
                    <th>QC Check</th>
                    <th>Approval Gate</th>
                    <th>Required</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {draft.workflowConfig.stages.map((st, idx) => (
                    <tr key={`${st.code}-${idx}`}>
                      <td className="mono">{idx + 1}</td>
                      <td>
                        <input
                          className="input"
                          style={{ minWidth: 165 }}
                          value={st.name}
                          onChange={(e) => {
                            const next = [...draft.workflowConfig.stages];
                            next[idx] = { ...next[idx], name: e.target.value };
                            setDraft((p) => ({ ...p, workflowConfig: { ...p.workflowConfig, stages: next } }));
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="input mono"
                          style={{ width: 110, minWidth: 110 }}
                          value={st.code}
                          onChange={(e) => {
                            const next = [...draft.workflowConfig.stages];
                            next[idx] = { ...next[idx], code: e.target.value };
                            setDraft((p) => ({ ...p, workflowConfig: { ...p.workflowConfig, stages: next } }));
                          }}
                        />
                      </td>
                      <td>
                        <select
                          className="select"
                          style={{ minWidth: 150 }}
                          value={st.departmentCode}
                          onChange={(e) => {
                            const dept = draft.departmentsWorkforce.departments.find((d) => d.code === e.target.value);
                            const next = [...draft.workflowConfig.stages];
                            next[idx] = {
                              ...next[idx],
                              departmentCode: e.target.value,
                              departmentName: dept?.name || e.target.value,
                            };
                            setDraft((p) => ({ ...p, workflowConfig: { ...p.workflowConfig, stages: next } }));
                          }}
                        >
                          {draft.departmentsWorkforce.departments.map((d) => (
                            <option key={d.code} value={d.code}>{d.name}</option>
                          ))}
                          {!draft.departmentsWorkforce.departments.some((d) => d.code === st.departmentCode) && st.departmentCode && (
                            <option value={st.departmentCode}>{st.departmentName || st.departmentCode}</option>
                          )}
                        </select>
                      </td>
                      <td>
                        <input
                          className="input"
                          type="number"
                          min={1}
                          style={{ width: 75 }}
                          value={st.slaHours}
                          onChange={(e) => {
                            const next = [...draft.workflowConfig.stages];
                            next[idx] = { ...next[idx], slaHours: Number(e.target.value) };
                            setDraft((p) => ({ ...p, workflowConfig: { ...p.workflowConfig, stages: next } }));
                          }}
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={st.needsQc}
                          onChange={(e) => {
                            const next = [...draft.workflowConfig.stages];
                            next[idx] = { ...next[idx], needsQc: e.target.checked };
                            setDraft((p) => ({ ...p, workflowConfig: { ...p.workflowConfig, stages: next } }));
                          }}
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={st.requiresApproval}
                          onChange={(e) => {
                            const next = [...draft.workflowConfig.stages];
                            next[idx] = { ...next[idx], requiresApproval: e.target.checked };
                            setDraft((p) => ({ ...p, workflowConfig: { ...p.workflowConfig, stages: next } }));
                          }}
                        />
                      </td>
                      <td>
                        <input
                          type="checkbox"
                          checked={st.required}
                          onChange={(e) => {
                            const next = [...draft.workflowConfig.stages];
                            next[idx] = { ...next[idx], required: e.target.checked };
                            setDraft((p) => ({ ...p, workflowConfig: { ...p.workflowConfig, stages: next } }));
                          }}
                        />
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button type="button" className="btn" style={{ padding: '4px 6px' }} onClick={() => moveStage(idx, -1)} disabled={idx === 0}>
                            <ArrowUp size={13} />
                          </button>
                          <button type="button" className="btn" style={{ padding: '4px 6px' }} onClick={() => moveStage(idx, 1)} disabled={idx === draft.workflowConfig.stages.length - 1}>
                            <ArrowDown size={13} />
                          </button>
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '4px 6px' }}
                            disabled={draft.workflowConfig.stages.length <= 1}
                            onClick={() =>
                              setDraft((p) => ({
                                ...p,
                                workflowConfig: {
                                  ...p.workflowConfig,
                                  stages: p.workflowConfig.stages
                                    .filter((_, i) => i !== idx)
                                    .map((s, newPos) => ({ ...s, position: newPos + 1 })),
                                },
                              }))
                            }
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {step === 5 && (
          <div style={{ display: 'grid', gap: 18 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              <h3 style={{ margin: 0 }}>Departments, Machines &amp; Workforce</h3>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  setDraft((p) => ({
                    ...p,
                    departmentsWorkforce: {
                      ...p.departmentsWorkforce,
                      departments: [
                        ...p.departmentsWorkforce.departments,
                        {
                          name: `Department ${p.departmentsWorkforce.departments.length + 1}`,
                          code: `DEPT-${p.departmentsWorkforce.departments.length + 1}`,
                          unitCode: p.companyProfile.factoryAddresses[0]?.code || 'UNIT-01',
                          workerCount: 5,
                          supervisorName: '',
                          supervisorContact: '',
                          dailyCapacityUnits: 200,
                        },
                      ],
                    },
                  }))
                }
              >
                <Plus size={14} /> Add Department
              </button>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Department Name *</th>
                    <th>Code</th>
                    <th>Workers</th>
                    <th>Supervisor</th>
                    <th>Daily Capacity</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {draft.departmentsWorkforce.departments.map((d, idx) => (
                    <tr key={idx}>
                      <td>
                        <input
                          className="input"
                          value={d.name}
                          onChange={(e) => {
                            const next = [...draft.departmentsWorkforce.departments];
                            next[idx] = { ...next[idx], name: e.target.value };
                            setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, departments: next } }));
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="input mono"
                          style={{ width: 110 }}
                          value={d.code}
                          onChange={(e) => {
                            const next = [...draft.departmentsWorkforce.departments];
                            next[idx] = { ...next[idx], code: e.target.value };
                            setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, departments: next } }));
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="input"
                          type="number"
                          min={0}
                          style={{ width: 80 }}
                          value={d.workerCount}
                          onChange={(e) => {
                            const next = [...draft.departmentsWorkforce.departments];
                            next[idx] = { ...next[idx], workerCount: Number(e.target.value) };
                            setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, departments: next } }));
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="input"
                          placeholder="Supervisor name (opt)"
                          value={d.supervisorName}
                          onChange={(e) => {
                            const next = [...draft.departmentsWorkforce.departments];
                            next[idx] = { ...next[idx], supervisorName: e.target.value };
                            setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, departments: next } }));
                          }}
                        />
                      </td>
                      <td>
                        <input
                          className="input"
                          type="number"
                          min={1}
                          style={{ width: 95 }}
                          value={d.dailyCapacityUnits}
                          onChange={(e) => {
                            const next = [...draft.departmentsWorkforce.departments];
                            next[idx] = { ...next[idx], dailyCapacityUnits: Number(e.target.value) };
                            setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, departments: next } }));
                          }}
                        />
                      </td>
                      <td>
                        {draft.departmentsWorkforce.departments.length > 1 && (
                          <button
                            type="button"
                            className="btn"
                            style={{ padding: '4px 8px' }}
                            onClick={() =>
                              setDraft((p) => ({
                                ...p,
                                departmentsWorkforce: {
                                  ...p.departmentsWorkforce,
                                  departments: p.departmentsWorkforce.departments.filter((_, i) => i !== idx),
                                },
                              }))
                            }
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Machines / Equipment */}
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <strong>Machines &amp; Equipment (Optional)</strong>
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    setDraft((p) => ({
                      ...p,
                      departmentsWorkforce: {
                        ...p.departmentsWorkforce,
                        machines: [
                          ...p.departmentsWorkforce.machines,
                          {
                            name: '',
                            code: `MCH-${p.departmentsWorkforce.machines.length + 1}`,
                            departmentCode: p.departmentsWorkforce.departments[0]?.code || 'PRODUCTION',
                            quantity: 1,
                            capacity: '',
                          },
                        ],
                      },
                    }))
                  }
                >
                  <Plus size={14} /> Add Machine
                </button>
              </div>
              {draft.departmentsWorkforce.machines.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--muted)' }}>No machines added yet. Click "Add Machine" to list key equipment.</div>
              ) : (
                <div style={{ display: 'grid', gap: 8 }}>
                  {draft.departmentsWorkforce.machines.map((m, idx) => (
                    <div key={idx} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1.5fr 80px 1fr auto', gap: 8 }}>
                      <input
                        className="input"
                        placeholder="Machine name (e.g., Lockstitch Sewing Machine)"
                        value={m.name}
                        onChange={(e) => {
                          const next = [...draft.departmentsWorkforce.machines];
                          next[idx] = { ...next[idx], name: e.target.value };
                          setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, machines: next } }));
                        }}
                      />
                      <input
                        className="input mono"
                        placeholder="Code"
                        value={m.code}
                        onChange={(e) => {
                          const next = [...draft.departmentsWorkforce.machines];
                          next[idx] = { ...next[idx], code: e.target.value };
                          setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, machines: next } }));
                        }}
                      />
                      <select
                        className="select"
                        value={m.departmentCode}
                        onChange={(e) => {
                          const next = [...draft.departmentsWorkforce.machines];
                          next[idx] = { ...next[idx], departmentCode: e.target.value };
                          setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, machines: next } }));
                        }}
                      >
                        {draft.departmentsWorkforce.departments.map((d) => (
                          <option key={d.code} value={d.code}>{d.name}</option>
                        ))}
                      </select>
                      <input
                        className="input"
                        type="number"
                        min={1}
                        value={m.quantity}
                        onChange={(e) => {
                          const next = [...draft.departmentsWorkforce.machines];
                          next[idx] = { ...next[idx], quantity: Number(e.target.value) };
                          setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, machines: next } }));
                        }}
                      />
                      <input
                        className="input"
                        placeholder="Capacity (e.g. 120/hr)"
                        value={m.capacity}
                        onChange={(e) => {
                          const next = [...draft.departmentsWorkforce.machines];
                          next[idx] = { ...next[idx], capacity: e.target.value };
                          setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, machines: next } }));
                        }}
                      />
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          setDraft((p) => ({
                            ...p,
                            departmentsWorkforce: {
                              ...p.departmentsWorkforce,
                              machines: p.departmentsWorkforce.machines.filter((_, i) => i !== idx),
                            },
                          }))
                        }
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Shifts & Working Days */}
            <div className="grid-2">
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <strong>Production Shifts</strong>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      setDraft((p) => ({
                        ...p,
                        departmentsWorkforce: {
                          ...p.departmentsWorkforce,
                          shifts: [
                            ...p.departmentsWorkforce.shifts,
                            { name: `Shift ${p.departmentsWorkforce.shifts.length + 1}`, startTime: '18:00', endTime: '02:00' },
                          ],
                        },
                      }))
                    }
                  >
                    <Plus size={14} /> Add Shift
                  </button>
                </div>
                <div style={{ display: 'grid', gap: 8 }}>
                  {draft.departmentsWorkforce.shifts.map((s, idx) => (
                    <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr 1fr auto', gap: 6 }}>
                      <input
                        className="input"
                        value={s.name}
                        onChange={(e) => {
                          const next = [...draft.departmentsWorkforce.shifts];
                          next[idx] = { ...next[idx], name: e.target.value };
                          setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, shifts: next } }));
                        }}
                      />
                      <input
                        className="input"
                        value={s.startTime}
                        onChange={(e) => {
                          const next = [...draft.departmentsWorkforce.shifts];
                          next[idx] = { ...next[idx], startTime: e.target.value };
                          setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, shifts: next } }));
                        }}
                      />
                      <input
                        className="input"
                        value={s.endTime}
                        onChange={(e) => {
                          const next = [...draft.departmentsWorkforce.shifts];
                          next[idx] = { ...next[idx], endTime: e.target.value };
                          setDraft((p) => ({ ...p, departmentsWorkforce: { ...p.departmentsWorkforce, shifts: next } }));
                        }}
                      />
                      {draft.departmentsWorkforce.shifts.length > 1 && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() =>
                            setDraft((p) => ({
                              ...p,
                              departmentsWorkforce: {
                                ...p.departmentsWorkforce,
                                shifts: p.departmentsWorkforce.shifts.filter((_, i) => i !== idx),
                              },
                            }))
                          }
                        >
                          <Trash2 size={14} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div style={{ display: 'grid', gap: 10 }}>
                <div>
                  <strong style={{ fontSize: 13 }}>Working Days</strong>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                    {WEEKDAYS.map((day) => {
                      const active = draft.departmentsWorkforce.workingDays.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          className={`btn ${active ? 'btn-primary' : ''}`}
                          style={{ padding: '4px 10px', fontSize: 12 }}
                          onClick={() =>
                            setDraft((p) => ({
                              ...p,
                              departmentsWorkforce: {
                                ...p.departmentsWorkforce,
                                workingDays: active
                                  ? p.departmentsWorkforce.workingDays.filter((d) => d !== day)
                                  : [...p.departmentsWorkforce.workingDays, day],
                              },
                            }))
                          }
                        >
                          {day}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <label style={{ fontSize: 13, fontWeight: 600 }}>
                  Working Hours / Day
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={24}
                    style={{ width: 120, marginTop: 4 }}
                    value={draft.departmentsWorkforce.workingHoursPerDay}
                    onChange={(e) =>
                      setDraft((p) => ({
                        ...p,
                        departmentsWorkforce: { ...p.departmentsWorkforce, workingHoursPerDay: Number(e.target.value) },
                      }))
                    }
                  />
                </label>
              </div>
            </div>
          </div>
        )}

        {step === 6 && (
          <div style={{ display: 'grid', gap: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <h3 style={{ margin: 0 }}>Inventory &amp; Raw Materials Configuration</h3>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Configure raw material categories, units, minimum stock alerts, storage bins, and optional initial stock balances. No fake stock is created automatically.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  setDraft((p) => ({
                    ...p,
                    inventorySetup: {
                      ...p.inventorySetup,
                      materials: [
                        ...p.inventorySetup.materials,
                        {
                          sku: `MAT-${p.inventorySetup.materials.length + 1}`,
                          name: '',
                          category: p.inventorySetup.categories[0] || 'Raw Material',
                          unitOfMeasurement: draft.manufacturingProfile.capacityUnit || 'units',
                          currentStock: 0,
                          minimumThreshold: 10,
                          storageLocation: '',
                          supplierName: '',
                          supplierContact: '',
                        },
                      ],
                    },
                  }))
                }
              >
                <Plus size={14} /> Add Raw Material
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <strong style={{ fontSize: 13 }}>Categories:</strong>
              {draft.inventorySetup.categories.map((c) => (
                <span key={c} className="badge badge-info">
                  {c}
                  <button
                    type="button"
                    style={{ border: 'none', background: 'transparent', cursor: 'pointer', fontWeight: 700, padding: '0 2px' }}
                    onClick={() =>
                      setDraft((p) => ({
                        ...p,
                        inventorySetup: { ...p.inventorySetup, categories: p.inventorySetup.categories.filter((x) => x !== c) },
                      }))
                    }
                  >
                    ×
                  </button>
                </span>
              ))}
              <input
                className="input"
                style={{ width: 170, padding: '4px 8px', fontSize: 12 }}
                placeholder="New category..."
                value={newCategoryText}
                onChange={(e) => setNewCategoryText(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                style={{ padding: '4px 10px', fontSize: 12 }}
                onClick={() => {
                  if (!newCategoryText.trim()) return;
                  setDraft((p) => ({
                    ...p,
                    inventorySetup: {
                      ...p.inventorySetup,
                      categories: [...new Set([...p.inventorySetup.categories, newCategoryText.trim()])],
                    },
                  }));
                  setNewCategoryText('');
                }}
              >
                Add Category
              </button>
            </div>

            {draft.inventorySetup.materials.length === 0 ? (
              <div className="alert alert-info" style={{ marginBottom: 0 }}>
                No materials added yet. Add your actual raw materials above, or click <strong>Skip Optional Step</strong> to configure inventory later.
              </div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>SKU *</th>
                      <th>Material Name *</th>
                      <th>Category</th>
                      <th>Unit</th>
                      <th>Current Stock (Opt)</th>
                      <th>Min Threshold</th>
                      <th>Storage Location</th>
                      <th>Supplier (Opt)</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {draft.inventorySetup.materials.map((m, idx) => (
                      <tr key={idx}>
                        <td>
                          <input
                            className="input mono"
                            style={{ width: 105 }}
                            value={m.sku}
                            onChange={(e) => {
                              const next = [...draft.inventorySetup.materials];
                              next[idx] = { ...next[idx], sku: e.target.value };
                              setDraft((p) => ({ ...p, inventorySetup: { ...p.inventorySetup, materials: next } }));
                            }}
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            placeholder="Material name"
                            value={m.name}
                            onChange={(e) => {
                              const next = [...draft.inventorySetup.materials];
                              next[idx] = { ...next[idx], name: e.target.value };
                              setDraft((p) => ({ ...p, inventorySetup: { ...p.inventorySetup, materials: next } }));
                            }}
                          />
                        </td>
                        <td>
                          <select
                            className="select"
                            value={m.category}
                            onChange={(e) => {
                              const next = [...draft.inventorySetup.materials];
                              next[idx] = { ...next[idx], category: e.target.value };
                              setDraft((p) => ({ ...p, inventorySetup: { ...p.inventorySetup, materials: next } }));
                            }}
                          >
                            {draft.inventorySetup.categories.map((c) => (
                              <option key={c} value={c}>{c}</option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <input
                            className="input"
                            style={{ width: 85 }}
                            value={m.unitOfMeasurement}
                            onChange={(e) => {
                              const next = [...draft.inventorySetup.materials];
                              next[idx] = { ...next[idx], unitOfMeasurement: e.target.value };
                              setDraft((p) => ({ ...p, inventorySetup: { ...p.inventorySetup, materials: next } }));
                            }}
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            type="number"
                            min={0}
                            style={{ width: 90 }}
                            value={m.currentStock}
                            onChange={(e) => {
                              const next = [...draft.inventorySetup.materials];
                              next[idx] = { ...next[idx], currentStock: Number(e.target.value) };
                              setDraft((p) => ({ ...p, inventorySetup: { ...p.inventorySetup, materials: next } }));
                            }}
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            type="number"
                            min={0}
                            style={{ width: 90 }}
                            value={m.minimumThreshold}
                            onChange={(e) => {
                              const next = [...draft.inventorySetup.materials];
                              next[idx] = { ...next[idx], minimumThreshold: Number(e.target.value) };
                              setDraft((p) => ({ ...p, inventorySetup: { ...p.inventorySetup, materials: next } }));
                            }}
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            placeholder="Bin / Store"
                            value={m.storageLocation}
                            onChange={(e) => {
                              const next = [...draft.inventorySetup.materials];
                              next[idx] = { ...next[idx], storageLocation: e.target.value };
                              setDraft((p) => ({ ...p, inventorySetup: { ...p.inventorySetup, materials: next } }));
                            }}
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            placeholder="Supplier name"
                            value={m.supplierName}
                            onChange={(e) => {
                              const next = [...draft.inventorySetup.materials];
                              next[idx] = { ...next[idx], supplierName: e.target.value };
                              setDraft((p) => ({ ...p, inventorySetup: { ...p.inventorySetup, materials: next } }));
                            }}
                          />
                        </td>
                        <td>
                          <button
                            type="button"
                            className="btn"
                            onClick={() =>
                              setDraft((p) => ({
                                ...p,
                                inventorySetup: {
                                  ...p.inventorySetup,
                                  materials: p.inventorySetup.materials.filter((_, i) => i !== idx),
                                },
                              }))
                            }
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {step === 7 && (
          <div style={{ display: 'grid', gap: 16 }}>
            <div>
              <h3 style={{ margin: 0 }}>Business &amp; Financial Configuration</h3>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                Configures operational preferences only—no invoices or payments are ever fabricated.
              </div>
            </div>
            <div className="grid-2">
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Default Currency
                <select
                  className="select"
                  value={draft.businessConfig.defaultCurrency}
                  onChange={(e) => setDraft((p) => ({ ...p, businessConfig: { ...p.businessConfig, defaultCurrency: e.target.value } }))}
                  style={{ marginTop: 4 }}
                >
                  <option value="INR">INR — Indian Rupee</option>
                  <option value="USD">USD — US Dollar</option>
                  <option value="EUR">EUR — Euro</option>
                  <option value="GBP">GBP — British Pound</option>
                  <option value="AED">AED — UAE Dirham</option>
                </select>
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Tax Configuration
                <select
                  className="select"
                  value={draft.businessConfig.taxSystem}
                  onChange={(e) => setDraft((p) => ({ ...p, businessConfig: { ...p.businessConfig, taxSystem: e.target.value } }))}
                  style={{ marginTop: 4 }}
                >
                  <option value="GST">GST (India)</option>
                  <option value="VAT">VAT</option>
                  <option value="Sales Tax">Sales Tax</option>
                  <option value="None">Tax Exempt / Export Zero-Rated</option>
                </select>
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Default Tax Rate (%)
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={100}
                  value={draft.businessConfig.defaultTaxRatePercent}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, businessConfig: { ...p.businessConfig, defaultTaxRatePercent: Number(e.target.value) } }))
                  }
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Commercial GSTIN (Optional)
                <input
                  className="input mono"
                  value={draft.businessConfig.gstin || draft.companyProfile.gstin}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, businessConfig: { ...p.businessConfig, gstin: e.target.value.toUpperCase() } }))
                  }
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Invoice Prefix
                <input
                  className="input mono"
                  value={draft.businessConfig.invoicePrefix}
                  onChange={(e) => setDraft((p) => ({ ...p, businessConfig: { ...p.businessConfig, invoicePrefix: e.target.value } }))}
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Standard Payment Terms (Days)
                <input
                  className="input"
                  type="number"
                  min={0}
                  value={draft.businessConfig.paymentTermsDays}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, businessConfig: { ...p.businessConfig, paymentTermsDays: Number(e.target.value) } }))
                  }
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Order Numbering Format
                <input
                  className="input mono"
                  value={draft.businessConfig.orderNumberFormat}
                  onChange={(e) => setDraft((p) => ({ ...p, businessConfig: { ...p.businessConfig, orderNumberFormat: e.target.value } }))}
                  style={{ marginTop: 4 }}
                />
              </label>
              <label style={{ fontSize: 13, fontWeight: 600 }}>
                Delivery &amp; Dispatch Preferences
                <input
                  className="input"
                  value={draft.businessConfig.dispatchPreferences}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, businessConfig: { ...p.businessConfig, dispatchPreferences: e.target.value } }))
                  }
                  style={{ marginTop: 4 }}
                />
              </label>
            </div>

            <div>
              <strong style={{ fontSize: 13 }}>Accepted Payment Methods</strong>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                {PAYMENT_OPTIONS.map((pm) => {
                  const selected = draft.businessConfig.acceptedPaymentMethods.includes(pm);
                  return (
                    <button
                      key={pm}
                      type="button"
                      className={`btn ${selected ? 'btn-primary' : ''}`}
                      style={{ padding: '6px 12px', fontSize: 12 }}
                      onClick={() =>
                        setDraft((p) => ({
                          ...p,
                          businessConfig: {
                            ...p.businessConfig,
                            acceptedPaymentMethods: selected
                              ? p.businessConfig.acceptedPaymentMethods.filter((x) => x !== pm)
                              : [...p.businessConfig.acceptedPaymentMethods, pm],
                          },
                        }))
                      }
                    >
                      {pm}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {step === 8 && (
          <div style={{ display: 'grid', gap: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div>
                <h3 style={{ margin: 0 }}>Team &amp; Role-Based Access</h3>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Assign manufacturing roles governed by PostgreSQL RLS and server-side RBAC. Existing registered users receive active memberships immediately; unregistered teammates stay queued until signup.
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() =>
                  setDraft((p) => ({
                    ...p,
                    teamSetup: {
                      invites: [...p.teamSetup.invites, { email: '', fullName: '', roleName: 'Production Manager' }],
                    },
                  }))
                }
              >
                <Plus size={14} /> Invite Team Member
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
              {rolesMeta.map((r) => (
                <div key={r.name} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, background: 'var(--surface-alt)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 700, fontSize: 13 }}>
                    <Shield size={13} color="#1d4ed8" /> {r.label}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 4 }}>{r.description}</div>
                </div>
              ))}
            </div>

            {draft.teamSetup.invites.length === 0 ? (
              <div className="alert alert-info" style={{ marginBottom: 0 }}>
                You are assigned <strong>Owner</strong> automatically. Add teammates above or skip this step and invite them later.
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 8 }}>
                {draft.teamSetup.invites.map((inv, idx) => (
                  <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr 1.2fr auto', gap: 8 }}>
                    <input
                      className="input"
                      type="email"
                      placeholder="colleague@company.com"
                      value={inv.email}
                      onChange={(e) => {
                        const next = [...draft.teamSetup.invites];
                        next[idx] = { ...next[idx], email: e.target.value };
                        setDraft((p) => ({ ...p, teamSetup: { invites: next } }));
                      }}
                    />
                    <input
                      className="input"
                      placeholder="Name (optional)"
                      value={inv.fullName}
                      onChange={(e) => {
                        const next = [...draft.teamSetup.invites];
                        next[idx] = { ...next[idx], fullName: e.target.value };
                        setDraft((p) => ({ ...p, teamSetup: { invites: next } }));
                      }}
                    />
                    <select
                      className="select"
                      value={inv.roleName}
                      onChange={(e) => {
                        const next = [...draft.teamSetup.invites];
                        next[idx] = { ...next[idx], roleName: e.target.value };
                        setDraft((p) => ({ ...p, teamSetup: { invites: next } }));
                      }}
                    >
                      {rolesMeta
                        .filter((r) => r.name !== 'Owner')
                        .map((r) => (
                          <option key={r.name} value={r.name}>{r.label}</option>
                        ))}
                    </select>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        setDraft((p) => ({
                          ...p,
                          teamSetup: { invites: p.teamSetup.invites.filter((_, i) => i !== idx) },
                        }))
                      }
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {step === 9 && (
          <div style={{ display: 'grid', gap: 16 }}>
            <h3 style={{ margin: 0 }}>Review &amp; Initialize Manufacturing Workspace</h3>
            <div className="grid-2">
              <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong>Company Profile</strong>
                  <button type="button" className="btn" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => setStep(2)}>Edit</button>
                </div>
                <div style={{ fontSize: 13 }}>
                  <div>{draft.companyProfile.companyName || '—'} ({draft.companyProfile.businessType})</div>
                  <div style={{ color: 'var(--muted)' }}>
                    {draft.companyProfile.industry} · {[draft.companyProfile.state, draft.companyProfile.country].filter(Boolean).join(', ')}
                  </div>
                  <div style={{ color: 'var(--muted)' }}>
                    {draft.companyProfile.factoryAddresses.length} factory unit(s) · {draft.companyProfile.employeeCount} employees
                  </div>
                </div>
              </div>

              <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong>Manufacturing Profile</strong>
                  <button type="button" className="btn" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => setStep(3)}>Edit</button>
                </div>
                <div style={{ fontSize: 13 }}>
                  <div>Products: {draft.manufacturingProfile.productsManufactured || '—'}</div>
                  <div style={{ color: 'var(--muted)' }}>
                    Model: {draft.manufacturingProfile.manufacturingModel} · Capacity: {draft.manufacturingProfile.monthlyProductionCapacity} {draft.manufacturingProfile.capacityUnit}/mo
                  </div>
                </div>
              </div>

              <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong>Production Workflow ({draft.workflowConfig.stages.length} Stages)</strong>
                  <button type="button" className="btn" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => setStep(4)}>Edit</button>
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  {draft.workflowConfig.stages.map((s) => s.name).join(' → ')}
                </div>
              </div>

              <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong>Departments &amp; Workforce</strong>
                  <button type="button" className="btn" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => setStep(5)}>Edit</button>
                </div>
                <div style={{ fontSize: 13 }}>
                  {draft.departmentsWorkforce.departments.length} department(s) · {draft.departmentsWorkforce.machines.length} machine(s) · {draft.departmentsWorkforce.shifts.length} shift(s)
                </div>
                <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                  Days: {draft.departmentsWorkforce.workingDays.join(', ')} ({draft.departmentsWorkforce.workingHoursPerDay} hrs/day)
                </div>
              </div>

              <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong>Inventory &amp; Materials</strong>
                  <button type="button" className="btn" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => setStep(6)}>Edit</button>
                </div>
                <div style={{ fontSize: 13 }}>
                  {draft.inventorySetup.materials.filter((m) => m.name.trim()).length} configured material(s) across {draft.inventorySetup.categories.length} categories
                </div>
              </div>

              <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6 }}>
                  <strong>Business Settings &amp; Team</strong>
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button type="button" className="btn" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => setStep(7)}>Edit Finance</button>
                    <button type="button" className="btn" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => setStep(8)}>Edit Team</button>
                  </div>
                </div>
                <div style={{ fontSize: 13 }}>
                  {draft.businessConfig.defaultCurrency} · Tax: {draft.businessConfig.taxSystem} ({draft.businessConfig.defaultTaxRatePercent}%) · Team invites: {draft.teamSetup.invites.length}
                </div>
              </div>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 10, padding: 12, borderRadius: 8, background: '#f0fdf4', border: '1px solid #86efac', fontSize: 13, fontWeight: 600 }}>
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              Confirm &amp; initialize my manufacturing workspace in PostgreSQL cleanly without duplicate records.
            </label>
          </div>
        )}

        {/* Navigation Footer */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 22, paddingTop: 16, borderTop: '1px solid var(--border)', flexWrap: 'wrap', gap: 10 }}>
          <button type="button" className="btn" onClick={() => setStep((s) => Math.max(1, s - 1))} disabled={step === 1 || busy}>
            <ArrowLeft size={14} /> Back
          </button>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {[6, 7, 8].includes(step) && (
              <button type="button" className="btn" onClick={handleSkipOptional} disabled={busy}>
                Skip Optional Step
              </button>
            )}
            {step < 9 ? (
              <button type="button" className="btn btn-primary" onClick={handleNext} disabled={busy}>
                Save &amp; Continue <ArrowRight size={14} />
              </button>
            ) : (
              <button type="button" className="btn btn-success" onClick={handleInitialize} disabled={busy}>
                <CheckCircle2 size={15} /> {busy ? 'Initializing Workspace...' : 'Confirm & Initialize Workspace'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
