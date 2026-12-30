export interface OnboardingStageTemplate {
  code: string;
  name: string;
  departmentCode: string;
  departmentName: string;
  slaHours: number;
  required: boolean;
  needsQc: boolean;
  requiresApproval: boolean;
}

export interface IndustryOnboardingTemplate {
  industryKey: string;
  industryLabel: string;
  workflowName: string;
  description: string;
  defaultUnitOfMeasure: string;
  suggestedDepartments: Array<{
    code: string;
    name: string;
    defaultWorkers: number;
    defaultDailyCapacity: number;
  }>;
  stages: OnboardingStageTemplate[];
}

export const ROLE_PERMISSION_TEMPLATES: Record<string, { label: string; description: string; permissions: string[] }> = {
  Owner: {
    label: 'Owner',
    description: 'Full organization ownership, settings, team access, AI recovery approvals, and financial ledger control.',
    permissions: [
      'workflows.read',
      'workflows.manage',
      'organizations.manage',
      'orders.read',
      'orders.manage',
      'inventory.read',
      'inventory.manage',
      'production.read',
      'production.manage',
      'quality.read',
      'quality.manage',
      'finance.read',
      'finance.manage',
      'knowledge.read',
      'knowledge.manage',
      'agent.run',
      'agent.approve',
      'audit.read',
    ],
  },
  Admin: {
    label: 'Admin',
    description: 'Workspace administration, team roles, workflows, operations, and AI approvals.',
    permissions: [
      'workflows.read',
      'workflows.manage',
      'organizations.manage',
      'orders.read',
      'orders.manage',
      'inventory.read',
      'inventory.manage',
      'production.read',
      'production.manage',
      'quality.read',
      'quality.manage',
      'finance.read',
      'knowledge.read',
      'knowledge.manage',
      'agent.run',
      'agent.approve',
      'audit.read',
    ],
  },
  'Production Manager': {
    label: 'Production Manager',
    description: 'Manages production batches, stage transitions, department scheduling, and recovery execution.',
    permissions: [
      'workflows.read',
      'workflows.manage',
      'orders.read',
      'orders.manage',
      'inventory.read',
      'production.read',
      'production.manage',
      'quality.read',
      'knowledge.read',
      'agent.run',
      'agent.approve',
      'audit.read',
    ],
  },
  'Inventory Manager': {
    label: 'Inventory Manager',
    description: 'Controls raw materials, stock receipts, warehouse allocations, and supplier expediting.',
    permissions: [
      'workflows.read',
      'orders.read',
      'inventory.read',
      'inventory.manage',
      'production.read',
      'knowledge.read',
      'agent.run',
      'agent.approve',
    ],
  },
  'Quality Manager': {
    label: 'Quality Manager',
    description: 'Conducts QC inspections, rework holds, defect logging, and quality SOPs.',
    permissions: [
      'workflows.read',
      'orders.read',
      'production.read',
      'quality.read',
      'quality.manage',
      'knowledge.read',
      'knowledge.manage',
      'agent.run',
    ],
  },
  'Finance Manager': {
    label: 'Finance Manager',
    description: 'Manages invoices, payments, order commercial preferences, and revenue analytics.',
    permissions: ['orders.read', 'finance.read', 'finance.manage', 'agent.run', 'audit.read'],
  },
  Supervisor: {
    label: 'Supervisor',
    description: 'Floor-level progress logging, batch handoffs, and shift execution tracking.',
    permissions: ['workflows.read', 'orders.read', 'inventory.read', 'production.read', 'production.manage', 'quality.read'],
  },
  Employee: {
    label: 'Employee',
    description: 'Read-only visibility across assigned orders, production schedules, and SOPs.',
    permissions: ['workflows.read', 'orders.read', 'production.read', 'inventory.read', 'quality.read', 'knowledge.read'],
  },
};

export const INDUSTRY_ONBOARDING_TEMPLATES: Record<string, IndustryOnboardingTemplate> = {
  apparel: {
    industryKey: 'apparel',
    industryLabel: 'Apparel & Garments',
    workflowName: 'Standard Apparel Cut-Make-Pack Pipeline',
    description: '12-stage configurable garment manufacturing pipeline from order intake to dispatch.',
    defaultUnitOfMeasure: 'meters',
    suggestedDepartments: [
      { code: 'SALES-OPS', name: 'Merchandising & Order Desk', defaultWorkers: 4, defaultDailyCapacity: 1200 },
      { code: 'PROCUREMENT', name: 'Procurement & Sourcing', defaultWorkers: 4, defaultDailyCapacity: 1200 },
      { code: 'STORES', name: 'Raw Material Stores & IQC', defaultWorkers: 6, defaultDailyCapacity: 1500 },
      { code: 'CUTTING', name: 'Fabric Cutting Floor', defaultWorkers: 12, defaultDailyCapacity: 800 },
      { code: 'STITCHING', name: 'Sewing & Stitching Lines', defaultWorkers: 40, defaultDailyCapacity: 600 },
      { code: 'OVERLOCK', name: 'Overlock & Flatlock Section', defaultWorkers: 16, defaultDailyCapacity: 700 },
      { code: 'FINISHING', name: 'Thread Trimming & Finishing', defaultWorkers: 14, defaultDailyCapacity: 850 },
      { code: 'PRESSING', name: 'Steam Pressing & Ironing', defaultWorkers: 10, defaultDailyCapacity: 900 },
      { code: 'QC', name: 'Final Quality Inspection', defaultWorkers: 8, defaultDailyCapacity: 950 },
      { code: 'PACKING', name: 'Packing & Dispatch Bay', defaultWorkers: 10, defaultDailyCapacity: 1000 },
    ],
    stages: [
      { code: 'ORD_RECV', name: 'Order Received', departmentCode: 'SALES-OPS', departmentName: 'Merchandising & Order Desk', slaHours: 8, required: true, needsQc: false, requiresApproval: false },
      { code: 'MAT_PROC', name: 'Raw Material Procurement', departmentCode: 'PROCUREMENT', departmentName: 'Procurement & Sourcing', slaHours: 24, required: true, needsQc: false, requiresApproval: true },
      { code: 'MAT_ARRV', name: 'Raw Material Arrival', departmentCode: 'STORES', departmentName: 'Raw Material Stores & IQC', slaHours: 16, required: true, needsQc: false, requiresApproval: false },
      { code: 'MAT_INSP', name: 'Material Inspection', departmentCode: 'STORES', departmentName: 'Raw Material Stores & IQC', slaHours: 12, required: true, needsQc: true, requiresApproval: true },
      { code: 'CUTTING', name: 'Cutting', departmentCode: 'CUTTING', departmentName: 'Fabric Cutting Floor', slaHours: 24, required: true, needsQc: false, requiresApproval: false },
      { code: 'STITCHING', name: 'Stitching', departmentCode: 'STITCHING', departmentName: 'Sewing & Stitching Lines', slaHours: 48, required: true, needsQc: false, requiresApproval: false },
      { code: 'OVERLOCK', name: 'Overlock', departmentCode: 'OVERLOCK', departmentName: 'Overlock & Flatlock Section', slaHours: 24, required: true, needsQc: false, requiresApproval: false },
      { code: 'TRIMMING', name: 'Thread Trimming', departmentCode: 'FINISHING', departmentName: 'Thread Trimming & Finishing', slaHours: 16, required: true, needsQc: false, requiresApproval: false },
      { code: 'PRESSING', name: 'Pressing', departmentCode: 'PRESSING', departmentName: 'Steam Pressing & Ironing', slaHours: 12, required: true, needsQc: false, requiresApproval: false },
      { code: 'QC_FINAL', name: 'Quality Check', departmentCode: 'QC', departmentName: 'Final Quality Inspection', slaHours: 12, required: true, needsQc: true, requiresApproval: true },
      { code: 'PACKING', name: 'Packing', departmentCode: 'PACKING', departmentName: 'Packing & Dispatch Bay', slaHours: 16, required: true, needsQc: false, requiresApproval: false },
      { code: 'DISPATCH', name: 'Dispatch', departmentCode: 'PACKING', departmentName: 'Packing & Dispatch Bay', slaHours: 8, required: true, needsQc: false, requiresApproval: true },
    ],
  },
  plastics: {
    industryKey: 'plastics',
    industryLabel: 'Plastics & Injection Molding',
    workflowName: 'Injection Molding Production Pipeline',
    description: 'Configurable polymer compounding, molding, trimming, QC, and dispatch flow.',
    defaultUnitOfMeasure: 'kg',
    suggestedDepartments: [
      { code: 'RESIN-STORE', name: 'Resin Store & Drying', defaultWorkers: 5, defaultDailyCapacity: 2000 },
      { code: 'MOLDING', name: 'Injection Molding Press Bay', defaultWorkers: 18, defaultDailyCapacity: 1500 },
      { code: 'DEFLASH', name: 'Deflashing & Secondary Ops', defaultWorkers: 10, defaultDailyCapacity: 1600 },
      { code: 'QC', name: 'Dimensional & Stress QC', defaultWorkers: 6, defaultDailyCapacity: 1800 },
      { code: 'DISPATCH', name: 'Packaging & Dispatch', defaultWorkers: 6, defaultDailyCapacity: 2000 },
    ],
    stages: [
      { code: 'ORD_RECV', name: 'Order Received', departmentCode: 'RESIN-STORE', departmentName: 'Resin Store & Drying', slaHours: 8, required: true, needsQc: false, requiresApproval: false },
      { code: 'RESIN_PREP', name: 'Resin Blending & Drying', departmentCode: 'RESIN-STORE', departmentName: 'Resin Store & Drying', slaHours: 12, required: true, needsQc: false, requiresApproval: false },
      { code: 'MOLD_SET', name: 'Tool & Mold Setup Inspection', departmentCode: 'MOLDING', departmentName: 'Injection Molding Press Bay', slaHours: 8, required: true, needsQc: true, requiresApproval: true },
      { code: 'MOLDING', name: 'Injection Molding Run', departmentCode: 'MOLDING', departmentName: 'Injection Molding Press Bay', slaHours: 48, required: true, needsQc: false, requiresApproval: false },
      { code: 'DEFLASH', name: 'Deflashing & Annealing', departmentCode: 'DEFLASH', departmentName: 'Deflashing & Secondary Ops', slaHours: 16, required: true, needsQc: false, requiresApproval: false },
      { code: 'QC_FINAL', name: 'Dimensional Quality Check', departmentCode: 'QC', departmentName: 'Dimensional & Stress QC', slaHours: 12, required: true, needsQc: true, requiresApproval: true },
      { code: 'DISPATCH', name: 'Packing & Dispatch', departmentCode: 'DISPATCH', departmentName: 'Packaging & Dispatch', slaHours: 12, required: true, needsQc: false, requiresApproval: false },
    ],
  },
  metal_cnc: {
    industryKey: 'metal_cnc',
    industryLabel: 'Metal Fabrication & CNC Machining',
    workflowName: 'Precision Machining & Fabrication Pipeline',
    description: 'Billet receipt, CNC machining, surface treatment, CMM inspection, and shipping.',
    defaultUnitOfMeasure: 'kg',
    suggestedDepartments: [
      { code: 'RAW-METAL', name: 'Bar Stock & Raw Stores', defaultWorkers: 5, defaultDailyCapacity: 800 },
      { code: 'CNC-SHOP', name: 'CNC Milling & Turning Bay', defaultWorkers: 16, defaultDailyCapacity: 400 },
      { code: 'SURFACE', name: 'Heat & Surface Treatment', defaultWorkers: 8, defaultDailyCapacity: 500 },
      { code: 'METROLOGY', name: 'Metrology & CMM QC Lab', defaultWorkers: 5, defaultDailyCapacity: 600 },
      { code: 'DISPATCH', name: 'Crating & Dispatch', defaultWorkers: 6, defaultDailyCapacity: 800 },
    ],
    stages: [
      { code: 'MAT_TEST', name: 'Raw Metal Certification & Intake', departmentCode: 'RAW-METAL', departmentName: 'Bar Stock & Raw Stores', slaHours: 12, required: true, needsQc: true, requiresApproval: true },
      { code: 'CUT_PREP', name: 'Blank Sawing & Prep', departmentCode: 'RAW-METAL', departmentName: 'Bar Stock & Raw Stores', slaHours: 12, required: true, needsQc: false, requiresApproval: false },
      { code: 'CNC_OPS', name: 'CNC Turning & Milling', departmentCode: 'CNC-SHOP', departmentName: 'CNC Milling & Turning Bay', slaHours: 48, required: true, needsQc: false, requiresApproval: false },
      { code: 'FINISHING', name: 'Deburring & Surface Coat', departmentCode: 'SURFACE', departmentName: 'Heat & Surface Treatment', slaHours: 24, required: true, needsQc: false, requiresApproval: false },
      { code: 'CMM_QC', name: 'Tolerance & CMM Inspection', departmentCode: 'METROLOGY', departmentName: 'Metrology & CMM QC Lab', slaHours: 12, required: true, needsQc: true, requiresApproval: true },
      { code: 'DISPATCH', name: 'Rust-Proof Packing & Dispatch', departmentCode: 'DISPATCH', departmentName: 'Crating & Dispatch', slaHours: 12, required: true, needsQc: false, requiresApproval: false },
    ],
  },
  electronics: {
    industryKey: 'electronics',
    industryLabel: 'Electronics & PCB Assembly',
    workflowName: 'SMT & Box-Build Assembly Pipeline',
    description: 'PCB kit verification, SMT placement, AOI inspection, burn-in, and dispatch.',
    defaultUnitOfMeasure: 'pieces',
    suggestedDepartments: [
      { code: 'KITTING', name: 'Component Kitting & ESD Store', defaultWorkers: 6, defaultDailyCapacity: 1000 },
      { code: 'SMT-LINE', name: 'SMT & Reflow Assembly', defaultWorkers: 14, defaultDailyCapacity: 800 },
      { code: 'TEST-QA', name: 'AOI & Functional Burn-In Lab', defaultWorkers: 8, defaultDailyCapacity: 700 },
      { code: 'BOX-PACK', name: 'Final Enclosure & Dispatch', defaultWorkers: 6, defaultDailyCapacity: 1000 },
    ],
    stages: [
      { code: 'ESD_KIT', name: 'BOM Kitting & Component Intake', departmentCode: 'KITTING', departmentName: 'Component Kitting & ESD Store', slaHours: 12, required: true, needsQc: true, requiresApproval: false },
      { code: 'SMT_POP', name: 'SMT Pick-Place & Reflow', departmentCode: 'SMT-LINE', departmentName: 'SMT & Reflow Assembly', slaHours: 24, required: true, needsQc: false, requiresApproval: false },
      { code: 'AOI_TEST', name: 'AOI & Functional Test', departmentCode: 'TEST-QA', departmentName: 'AOI & Functional Burn-In Lab', slaHours: 16, required: true, needsQc: true, requiresApproval: true },
      { code: 'PACK_SHIP', name: 'Anti-Static Packing & Dispatch', departmentCode: 'BOX-PACK', departmentName: 'Final Enclosure & Dispatch', slaHours: 12, required: true, needsQc: false, requiresApproval: false },
    ],
  },
  custom: {
    industryKey: 'custom',
    industryLabel: 'Custom Discrete / Process Manufacturing',
    workflowName: 'Standard Manufacturing Workflow',
    description: 'Flexible baseline pipeline ready to customize for any manufacturing sector.',
    defaultUnitOfMeasure: 'units',
    suggestedDepartments: [
      { code: 'INTAKE', name: 'Material Intake & Stores', defaultWorkers: 4, defaultDailyCapacity: 500 },
      { code: 'PRODUCTION', name: 'Primary Production Floor', defaultWorkers: 15, defaultDailyCapacity: 400 },
      { code: 'QC', name: 'Quality Assurance', defaultWorkers: 4, defaultDailyCapacity: 500 },
      { code: 'DISPATCH', name: 'Packing & Dispatch', defaultWorkers: 4, defaultDailyCapacity: 500 },
    ],
    stages: [
      { code: 'MAT_INTAKE', name: 'Material Intake & Readiness', departmentCode: 'INTAKE', departmentName: 'Material Intake & Stores', slaHours: 16, required: true, needsQc: false, requiresApproval: false },
      { code: 'FABRICATION', name: 'Primary Fabrication / Assembly', departmentCode: 'PRODUCTION', departmentName: 'Primary Production Floor', slaHours: 48, required: true, needsQc: false, requiresApproval: false },
      { code: 'QUALITY', name: 'Quality Verification', departmentCode: 'QC', departmentName: 'Quality Assurance', slaHours: 12, required: true, needsQc: true, requiresApproval: true },
      { code: 'DISPATCH', name: 'Packing & Dispatch', departmentCode: 'DISPATCH', departmentName: 'Packing & Dispatch', slaHours: 12, required: true, needsQc: false, requiresApproval: false },
    ],
  },
};
