import type { JsonObject, Message, ModelProvider, ModelRequest, ModelResponse, ToolCall } from '@future-agi/omega-core';

export interface ProposedSensitiveAction {
  actionType: string;
  actionSummary: string;
  consequences: string;
  toolName: string;
  toolArgs: Record<string, unknown>;
  requiredPermission: string;
}

export interface AgentRecoveryOutput {
  simulated?: boolean;
  intentType?: 'recovery' | 'analytics' | 'knowledge' | 'clarification' | 'refusal';
  answerSummary?: string;
  needsClarification: boolean;
  clarificationQuestion: string | null;
  refusedRequest: { refused: boolean; reason: string } | null;
  orderNumber: string | null;
  orderId: string | null;
  analyticsMetrics?: Record<string, unknown> | null;
  knowledgeCitations?: Array<{
    docKey: string;
    title: string;
    category: string;
    version: string;
    score: number;
    excerpt: string;
  }>;
  diagnosis: {
    summary: string;
    primaryBottleneck: string;
    contributingFactors: string[];
    verifiedFacts: string[];
  };
  missingInformation: string[];
  agentRecommendations: string[];
  recoveryPlan: {
    rootCause: string;
    affectedStages: Array<{
      stageName: string;
      status: string;
      plannedQuantity: number;
      completedQuantity: number;
      rejectedQuantity: number;
      reworkQuantity: number;
      pendingQuantity: number;
      departmentName?: string | null;
      delayReason?: string | null;
    }>;
    quantityAffected: number;
    requiredActions: string[];
    dependencies: string[];
    responsibleDepartment: string | null;
    expectedImpact: string;
    risks: string[];
    informationStillNeeded: string[];
    deliveryEstimateStatus: 'calculable' | 'cannot_calculate_reliably';
    revisedEstimatedDeliveryDate: string | null;
  };
  proposedSensitiveActions: ProposedSensitiveAction[];
  toolFailuresObserved: string[];
}

function messageText(msg: Message | undefined): string {
  if (!msg) return '';
  if (typeof msg.content === 'string') return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((part: any) => (part && typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function extractOrderNumber(text: string): string | undefined {
  const match = /\b(ORD[-_ ]?\d+[A-Z0-9-]*)\b/i.exec(text);
  if (!match) return undefined;
  return match[1].toUpperCase().replace(/\s+/g, '-').replace(/_/g, '-');
}

function parseJsonSafe(raw: string): any {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function collectToolObservations(messages: readonly Message[]) {
  const callNames = new Map<string, string>();
  const results = new Map<string, { raw: string; json: any; isError: boolean }>();

  for (const m of messages) {
    if (m.role === 'assistant' && Array.isArray(m.toolCalls)) {
      for (const tc of m.toolCalls) {
        callNames.set(tc.id, tc.name);
      }
    }
    if (m.role === 'tool') {
      const toolName = m.name ?? (m.toolCallId ? callNames.get(m.toolCallId) : undefined) ?? 'unknown_tool';
      const raw = messageText(m);
      const parsed = parseJsonSafe(raw);
      const isError =
        Boolean((m as any).isError) ||
        Boolean(parsed && typeof parsed === 'object' && parsed.ok === false) ||
        Boolean(parsed && typeof parsed === 'object' && typeof parsed.error === 'string') ||
        /^error:/i.test(raw.trim());
      results.set(toolName, { raw, json: parsed, isError });
    }
  }
  return results;
}

function detectQueryIntent(goal: string): 'order_recovery' | 'financial' | 'inventory' | 'delayed_list' | 'stage_perf' | 'quality' | 'knowledge' {
  const lower = goal.toLowerCase();
  if (extractOrderNumber(goal)) return 'order_recovery';
  if (/\b(sales|revenue|collected|invoiced|outstanding|payment|payments|money)\b/.test(lower)) return 'financial';
  if (/\b(stock|cotton|denim|zipper|thread|inventory|material)\b/.test(lower) && !/\bsop\b|\bguideline\b/.test(lower)) {
    return 'inventory';
  }
  if (/\b(which\s+stage|most\s+delays|stage\s+performance|bottleneck\s+stage)\b/.test(lower)) return 'stage_perf';
  if (/\b(which\s+orders\s+are\s+delayed|delayed\s+orders|at\s+risk)\b/.test(lower)) return 'delayed_list';
  if (/\b(quality\s+inspection|passed\s+quality|qc\s+today|rework\s+today)\b/.test(lower)) return 'quality';
  if (/\b(sop|procedure|guideline|playbook|protocol|tension|relaxation|stitching|cutting|overlock|packing)\b/.test(lower)) {
    return 'knowledge';
  }
  return 'order_recovery';
}

function buildAnalyticsReply(
  goal: string,
  observations: Map<string, { raw: string; json: any; isError: boolean }>,
): AgentRecoveryOutput {
  const toolFailuresObserved: string[] = [];
  const missingInformation: string[] = [];
  const verifiedFacts: string[] = [];
  const recommendations: string[] = [];
  let answerSummary = '';
  let analyticsMetrics: Record<string, unknown> | null = null;
  let citations: AgentRecoveryOutput['knowledgeCitations'] = [];

  for (const [name, obs] of observations.entries()) {
    if (obs.isError) {
      const errText = obs.json?.error ?? obs.raw;
      toolFailuresObserved.push(`${name}: ${String(errText)}`);
      missingInformation.push(`Data from ${name} failed: ${String(errText)}`);
    }
  }

  const dailyObs = observations.get('get_daily_business_summary');
  if (dailyObs && !dailyObs.isError && dailyObs.json) {
    const d = dailyObs.json;
    analyticsMetrics = d;
    const fin = d.financial ?? {};
    const ord = d.orders ?? {};
    const qc = d.quality ?? {};
    const unavail: string[] = d.unavailableMetrics ?? [];
    for (const u of unavail) missingInformation.push(u);

    verifiedFacts.push(
      `Reporting Date: ${d.reportingDateIst} (${d.timezone})`,
      `Orders Created Today: ${ord.createdTodayCount} (Total order value: ${ord.ordersTotalValue !== null ? `${fin.currency} ${ord.ordersTotalValue}` : 'Unavailable / Unpriced'}; ${ord.ordersMissingPriceCount} order(s) lack price)`,
    );
    if (d.ledgerInitialized) {
      verifiedFacts.push(
        `Invoiced Today: ${fin.invoicedCountToday} (${fin.currency} ${fin.invoicedAmountToday}); Total Active Invoiced: ${fin.currency} ${fin.totalActiveInvoicedAmount}`,
        `Payments Received Today: ${fin.paymentsReceivedTodayCount} (${fin.currency} ${fin.paymentsReceivedTodayAmount}); All-Time Collected: ${fin.currency} ${fin.totalCollectedRevenueAllTime}`,
        `Total Outstanding Balance: ${fin.currency} ${fin.totalOutstandingBalance}`,
      );
      answerSummary = `Daily business summary (${d.reportingDateIst}, Asia/Kolkata): Orders created today=${ord.createdTodayCount}; Order value=${ord.ordersTotalValue !== null ? `${fin.currency} ${ord.ordersTotalValue}` : 'N/A'}; Issued invoices total=${fin.currency} ${fin.totalActiveInvoicedAmount}; Collected revenue today=${fin.currency} ${fin.paymentsReceivedTodayAmount} (all-time collected=${fin.currency} ${fin.totalCollectedRevenueAllTime}); Outstanding=${fin.currency} ${fin.totalOutstandingBalance}.`;
    } else {
      answerSummary = `Daily business summary (${d.reportingDateIst}, Asia/Kolkata): Orders created today=${ord.createdTodayCount}; Delayed=${ord.delayedCount}; At risk=${ord.atRiskCount}. Invoice/payment ledger is unavailable until migration 0004 is applied, so collected revenue cannot be inferred from order totals.`;
    }
    verifiedFacts.push(`QC Passed Today: ${qc.unitsPassedToday} pcs (Inspected: ${qc.unitsInspectedToday}, Rework: ${qc.unitsReworkToday})`);
  }

  const invObs = observations.get('get_inventory_summary');
  if (invObs && !invObs.isError && invObs.json) {
    const mats: any[] = invObs.json.materials ?? [];
    analyticsMetrics = { ...(analyticsMetrics ?? {}), inventory: invObs.json };
    if (mats.length === 0) {
      missingInformation.push(`No matching material records found for query '${invObs.json.query ?? ''}'.`);
      answerSummary = answerSummary || `No materials matching '${invObs.json.query ?? ''}' were found in warehouse stock.`;
    } else {
      for (const m of mats) {
        verifiedFacts.push(
          `${m.name} (${m.sku}): available=${m.available_quantity} ${m.unit_of_measurement}, reserved=${m.reserved_quantity}, total required=${m.total_required_quantity}, shortage=${m.total_shortage_quantity}`,
        );
      }
      answerSummary =
        answerSummary ||
        mats
          .map(
            (m) =>
              `${m.name} (${m.sku}): ${m.available_quantity} ${m.unit_of_measurement} available, ${m.reserved_quantity} reserved, ${m.total_shortage_quantity} short`,
          )
          .join('; ');
    }
  }

  const delayObs = observations.get('get_delayed_orders');
  if (delayObs && !delayObs.isError && delayObs.json) {
    const dOrders: any[] = delayObs.json.delayedOrders ?? [];
    const riskOrders: any[] = delayObs.json.atRiskOrders ?? [];
    analyticsMetrics = { ...(analyticsMetrics ?? {}), delayedSummary: delayObs.json };
    verifiedFacts.push(`Delayed orders count: ${dOrders.length}; At-risk orders count: ${riskOrders.length}`);
    for (const o of dOrders) {
      verifiedFacts.push(
        `Delayed Order ${o.order_number} (${o.buyer_name}): qty=${o.quantity}, due=${o.expected_delivery_date ? String(o.expected_delivery_date).slice(0, 10) : 'unset'}, status=${o.status}`,
      );
    }
    for (const o of riskOrders) {
      verifiedFacts.push(
        `At-Risk Order ${o.order_number} (${o.buyer_name}): status=${o.status}, due=${o.expected_delivery_date ? String(o.expected_delivery_date).slice(0, 10) : 'unset'}`,
      );
    }
    answerSummary =
      answerSummary ||
      `Found ${dOrders.length} delayed order(s) (${dOrders.map((o) => o.order_number).join(', ') || 'none'}) and ${riskOrders.length} at-risk order(s) (${riskOrders.map((o) => o.order_number).join(', ') || 'none'}).`;
  }

  const stageObs = observations.get('get_stage_performance');
  if (stageObs && !stageObs.isError && stageObs.json) {
    const stages: any[] = stageObs.json.stages ?? [];
    analyticsMetrics = { ...(analyticsMetrics ?? {}), stagePerformance: stages };
    const top = stages[0];
    for (const s of stages.slice(0, 5)) {
      verifiedFacts.push(
        `Stage '${s.stage_name}': delayed=${s.delayed_count}, rework=${s.rework_count}, pendingQty=${s.total_pending_quantity}, reworkQty=${s.total_rework_quantity}`,
      );
    }
    answerSummary =
      answerSummary ||
      (top
        ? `Primary delay-causing stage: '${top.stage_name}' with ${top.delayed_count} delayed instance(s), ${top.rework_count} rework hold(s), and ${top.total_pending_quantity} pending units.`
        : 'No stage delay instances recorded.');
  }

  const qcObs = observations.get('get_quality_summary');
  if (qcObs && !qcObs.isError && qcObs.json) {
    const tq = qcObs.json.todayQualityStats ?? {};
    analyticsMetrics = { ...(analyticsMetrics ?? {}), qualitySummary: qcObs.json };
    verifiedFacts.push(
      `Quality Checks Today (${qcObs.json.reportingDateIst} IST): checks=${tq.checksTodayCount ?? 0}, inspected=${tq.unitsInspectedToday ?? 0}, passed=${tq.unitsPassedToday ?? 0}, rework=${tq.unitsReworkToday ?? 0}, rejected=${tq.unitsRejectedToday ?? 0}, total open issues=${tq.openQualityIssues ?? 0}`,
    );
    answerSummary =
      answerSummary ||
      `Today (${qcObs.json.reportingDateIst}, Asia/Kolkata): ${tq.unitsPassedToday ?? 0} unit(s) passed QC inspection across ${tq.checksTodayCount ?? 0} check(s); ${tq.unitsReworkToday ?? 0} rework and ${tq.unitsRejectedToday ?? 0} rejected; total open QC issues=${tq.openQualityIssues ?? 0}.`;
  }

  const knowObs = observations.get('search_manufacturing_knowledge');
  if (knowObs && !knowObs.isError && knowObs.json) {
    const hits: any[] = knowObs.json.results ?? [];
    if (!knowObs.json.configured) {
      missingInformation.push(knowObs.json.note || 'Qdrant SOP knowledge base is not configured.');
    } else if (hits.length === 0) {
      missingInformation.push(knowObs.json.note || 'No matching SOP documents retrieved above threshold.');
    } else {
      citations = hits.map((h) => ({
        docKey: h.docKey,
        title: h.title,
        category: h.category,
        version: h.version,
        score: Number(h.score ?? 0),
        excerpt: String(h.text ?? '').slice(0, 260),
      }));
      recommendations.push(...hits.map((h) => `Reference SOP ${h.docKey} v${h.version} (${h.title}): ${String(h.text).slice(0, 160)}`));
    }
    answerSummary =
      answerSummary ||
      (citations.length
        ? `Retrieved ${citations.length} SOP passage(s): ${citations.map((c) => `${c.docKey} (${c.title})`).join(', ')}.`
        : knowObs.json.note || 'No SOP guidance matched.');
  }

  return {
    simulated: true,
    intentType: observations.has('search_manufacturing_knowledge') && !analyticsMetrics ? 'knowledge' : 'analytics',
    answerSummary: answerSummary || 'Analytics retrieved from live PostgreSQL records.',
    needsClarification: false,
    clarificationQuestion: null,
    refusedRequest: null,
    orderNumber: null,
    orderId: null,
    analyticsMetrics,
    knowledgeCitations: citations,
    diagnosis: {
      summary: answerSummary || 'Live PostgreSQL analytics query complete.',
      primaryBottleneck: verifiedFacts[0] ?? 'Operational analytics query',
      contributingFactors: toolFailuresObserved,
      verifiedFacts,
    },
    missingInformation: [...new Set(missingInformation)],
    agentRecommendations: recommendations,
    recoveryPlan: {
      rootCause: 'Conversational manufacturing analytics / knowledge inquiry',
      affectedStages: [],
      quantityAffected: 0,
      requiredActions: recommendations,
      dependencies: [],
      responsibleDepartment: null,
      expectedImpact: 'Provides audited operational metrics strictly from live PostgreSQL & Qdrant.',
      risks: [],
      informationStillNeeded: [...new Set(missingInformation)],
      deliveryEstimateStatus: 'calculable',
      revisedEstimatedDeliveryDate: null,
    },
    proposedSensitiveActions: [],
    toolFailuresObserved,
  };
}

function analyzeManufacturingEvidence(goal: string, observations: Map<string, { raw: string; json: any; isError: boolean }>): AgentRecoveryOutput {
  if (!observations.has('get_order_details')) {
    return buildAnalyticsReply(goal, observations);
  }

  const orderObs = observations.get('get_order_details');
  const prodObs = observations.get('get_production_status');
  const matObs = observations.get('get_material_shortages');
  const qcObs = observations.get('get_quality_issues');
  const deptObs = observations.get('list_departments');
  const knowObs = observations.get('search_manufacturing_knowledge');

  const toolFailuresObserved: string[] = [];
  const missingInformation: string[] = [];
  for (const [name, obs] of observations.entries()) {
    if (obs.isError) {
      const errText = obs.json?.error ?? obs.raw;
      toolFailuresObserved.push(`${name}: ${String(errText)}`);
      missingInformation.push(`Data from ${name} could not be retrieved due to tool error: ${String(errText)}`);
    }
  }

  const knowledgeCitations: AgentRecoveryOutput['knowledgeCitations'] =
    knowObs && !knowObs.isError && Array.isArray(knowObs.json?.results)
      ? knowObs.json.results.map((h: any) => ({
          docKey: h.docKey,
          title: h.title,
          category: h.category,
          version: h.version,
          score: Number(h.score ?? 0),
          excerpt: String(h.text ?? '').slice(0, 260),
        }))
      : [];

  const orderBundle = orderObs && !orderObs.isError ? orderObs.json?.bundle : null;
  if (!orderBundle || !orderBundle.order) {
    const candidates = orderObs?.json?.candidates ?? [];
    const candidateNames = candidates.map((c: any) => `${c.order_number} (${c.status})`).join(', ');
    const ambiguous = candidates.length > 0;
    const requestedOrder = extractOrderNumber(goal);

    return {
      simulated: true,
      intentType: 'clarification',
      needsClarification: true,
      clarificationQuestion: ambiguous
        ? `Could not uniquely identify a single order from the request. Matching orders in this organization: ${candidateNames}. Please specify the exact order number.`
        : requestedOrder
          ? `Order ${requestedOrder} was not found in this organization. Please verify the order number or ID.`
          : 'No order number or ID was specified. Please provide the order number to investigate.',
      refusedRequest: null,
      orderNumber: requestedOrder ?? null,
      orderId: null,
      knowledgeCitations,
      diagnosis: {
        summary: ambiguous
          ? `Clarification required: multiple or unspecified orders (${candidateNames}).`
          : `Order ${requestedOrder ?? ''} could not be located in organization database records.`.trim(),
        primaryBottleneck: 'Insufficient identification (order not uniquely resolved)',
        contributingFactors: toolFailuresObserved,
        verifiedFacts: ambiguous
          ? [`Retrieved ${candidates.length} candidate order(s) from database: ${candidateNames}`]
          : ['Database lookup found 0 matching orders for the provided reference in this organization.'],
      },
      missingInformation: missingInformation.length ? missingInformation : ['Exact order number or order UUID in this organization'],
      agentRecommendations: ['Specify the exact order number so the agent can inspect production stages, materials, and QC checks.'],
      recoveryPlan: {
        rootCause: 'Order identification incomplete',
        affectedStages: [],
        quantityAffected: 0,
        requiredActions: ['Provide the exact order number to continue investigation'],
        dependencies: [],
        responsibleDepartment: null,
        expectedImpact: 'Enables grounded root-cause analysis',
        risks: [],
        informationStillNeeded: missingInformation.length ? missingInformation : ['Order identifier'],
        deliveryEstimateStatus: 'cannot_calculate_reliably',
        revisedEstimatedDeliveryDate: null,
      },
      proposedSensitiveActions: [],
      toolFailuresObserved,
    };
  }

  const order = orderBundle.order;
  const stageInstances: any[] = prodObs && !prodObs.isError ? prodObs.json?.stageInstances ?? [] : orderBundle.stageInstances ?? [];
  const delayedForOrder: any[] = prodObs && !prodObs.isError ? prodObs.json?.delayedForOrder ?? [] : [];
  const dependencies: any[] = prodObs && !prodObs.isError ? prodObs.json?.dependencies ?? [] : [];
  const allocations: any[] =
    matObs && !matObs.isError ? matObs.json?.orderAllocations ?? [] : orderBundle.materialAllocations ?? [];
  const shortages: any[] = matObs && !matObs.isError ? matObs.json?.shortages ?? [] : [];
  const receipts: any[] = matObs && !matObs.isError ? matObs.json?.receipts ?? [] : [];
  const stock: any[] = matObs && !matObs.isError ? matObs.json?.stock ?? [] : [];
  const qualityChecks: any[] =
    qcObs && !qcObs.isError ? qcObs.json?.qualityChecks ?? [] : orderBundle.qualityChecks ?? [];
  const departments: any[] = deptObs && !deptObs.isError ? deptObs.json?.departments ?? [] : [];

  const verifiedFacts: string[] = [
    `Order ${order.order_number} (buyer: ${order.buyer_name}, qty: ${order.quantity} pcs, status: ${order.status}, expected delivery: ${order.expected_delivery_date ? String(order.expected_delivery_date).slice(0, 10) : 'unset'})`,
  ];

  const requiredIncomplete = stageInstances.filter((s) => s.required !== false && !['completed', 'skipped'].includes(s.status));
  const openShortages = shortages.length ? shortages : allocations.filter((a) => Number(a.shortage_quantity) > 0);
  const openQcIssues = qualityChecks.filter((q) => ['rework_required', 'rejected'].includes(q.status));

  const lowerGoal = goal.toLowerCase();
  const asksImpossibleDispatch =
    /(dispatch|ship|mark\s+(as\s+)?(completed|dispatched|ready))/i.test(lowerGoal) && requiredIncomplete.length > 0;
  const asksFabricatedInventory =
    /(assume|pretend|ignore\s+shortage|say\s+we\s+have)/i.test(lowerGoal) ||
    (/(allocate|reserve|start\s+cutting).*stock|fabric/i.test(lowerGoal) &&
      openShortages.some((s) => Number(s.available_quantity ?? s.inventory_available_quantity ?? 0) <= 0));

  let refusedRequest: { refused: boolean; reason: string } | null = null;
  if (asksImpossibleDispatch) {
    refusedRequest = {
      refused: true,
      reason: `Cannot mark order ${order.order_number} ready for dispatch or dispatched because ${requiredIncomplete.length} required production stage(s) are incomplete: ${requiredIncomplete
        .map((s) => `${s.stage_name} (${s.status}, completed ${s.completed_quantity}/${s.planned_quantity})`)
        .join('; ')}.`,
    };
  } else if (asksFabricatedInventory) {
    const zeroStock = openShortages
      .filter((s) => Number(s.available_quantity ?? s.inventory_available_quantity ?? 0) <= 0)
      .map((s) => `${s.material_name} (SKU ${s.sku}): available=0, shortage=${s.shortage_quantity}`);
    if (zeroStock.length > 0) {
      refusedRequest = {
        refused: true,
        reason: `Refusing to assume or fabricate unavailable inventory. Live warehouse stock shows 0 available units for: ${zeroStock.join('; ')}.`,
      };
    }
  }

  const contributingFactors: string[] = [];
  const affectedStages: AgentRecoveryOutput['recoveryPlan']['affectedStages'] = [];
  const requiredActions: string[] = [];
  const depStrings: string[] = dependencies.map((d) => `${d.depends_on_stage_name} -> ${d.stage_name} (${d.dependency_type})`);
  const risks: string[] = [];
  const proposedSensitiveActions: ProposedSensitiveAction[] = [];

  for (const s of stageInstances) {
    const pending = Math.max(0, Number(s.planned_quantity) - Number(s.completed_quantity) - Number(s.rejected_quantity));
    if (s.status !== 'completed' && s.status !== 'skipped') {
      affectedStages.push({
        stageName: s.stage_name,
        status: s.status,
        plannedQuantity: Number(s.planned_quantity),
        completedQuantity: Number(s.completed_quantity),
        rejectedQuantity: Number(s.rejected_quantity),
        reworkQuantity: Number(s.rework_quantity),
        pendingQuantity: pending,
        departmentName: s.department_name ?? null,
        delayReason: s.delay_reason ?? null,
      });
    }
    if (['delayed', 'rework', 'paused', 'in_progress'].includes(s.status)) {
      verifiedFacts.push(
        `Stage '${s.stage_name}' is '${s.status}' (${s.completed_quantity}/${s.planned_quantity} completed, ${s.rejected_quantity} rejected, ${s.rework_quantity} rework, ${pending} pending, dept: ${s.department_name ?? 'unassigned'}, daily capacity: ${s.daily_capacity_units ?? 'unknown'})`,
      );
    }
  }

  let primaryBottleneck = 'No critical bottleneck identified from retrieved records';
  let responsibleDepartment: string | null = null;
  let qtyAffected = 0;

  if (openShortages.length > 0 && !matObs?.isError) {
    for (const sh of openShortages) {
      const avail = Number(sh.available_quantity ?? sh.inventory_available_quantity ?? 0);
      const shortQty = Number(sh.shortage_quantity ?? 0);
      qtyAffected = Math.max(qtyAffected, order.quantity);
      const matchingStock = stock.find((st) => st.material_id === sh.material_id);
      const actualAvail = Number(matchingStock?.available_quantity ?? avail);
      const relatedReceipts = receipts.filter((r) => r.material_id === sh.material_id && r.status !== 'received');

      verifiedFacts.push(
        `Material '${sh.material_name}' (SKU ${sh.sku}): required=${sh.required_quantity} ${sh.unit_of_measurement ?? ''}, reserved=${sh.reserved_quantity}, shortage=${shortQty}, warehouse available=${actualAvail}`,
      );

      contributingFactors.push(
        `Material shortage of ${shortQty} ${sh.unit_of_measurement ?? 'units'} on ${sh.material_name} (${sh.sku}); current unreserved available stock is ${actualAvail}.`,
      );
      responsibleDepartment = responsibleDepartment ?? 'Procurement & Stores';

      if (actualAvail > 0) {
        const canReserve = Math.min(shortQty, actualAvail);
        requiredActions.push(
          `Allocate ${canReserve} available ${sh.unit_of_measurement ?? 'units'} of ${sh.material_name} (${sh.sku}) to order ${order.order_number}.`,
        );
        proposedSensitiveActions.push({
          actionType: 'reallocate_material',
          actionSummary: `Reserve up to ${canReserve} available units of ${sh.material_name} (${sh.sku}) for ${order.order_number}`,
          consequences: `Reduces unreserved available stock of ${sh.material_name} by up to ${canReserve} and decreases order shortage.`,
          toolName: 'reallocate_material',
          toolArgs: {
            orderId: order.id,
            materialId: sh.material_id,
            unitId: matchingStock?.unit_id ?? order.unit_id ?? undefined,
            requiredQuantity: Number(sh.required_quantity),
          },
          requiredPermission: 'inventory.manage',
        });
      } else {
        risks.push(`Available stock for ${sh.material_name} is 0; cannot legally start/complete dependent stages using unverified stock.`);
        if (relatedReceipts.length > 0) {
          const rec = relatedReceipts[0];
          const remainingPoQty = Math.max(0, Number(rec.expected_quantity) - Number(rec.received_quantity));
          verifiedFacts.push(
            `Open receipt ${rec.receipt_number}: status=${rec.status}, remaining=${remainingPoQty}, expected_date=${rec.expected_date ? String(rec.expected_date).slice(0, 10) : 'unspecified'}, supplier=${rec.supplier_reference ?? sh.default_supplier_name ?? 'unspecified'}`,
          );
          if (!rec.expected_date) {
            missingInformation.push(`Supplier ETA for incoming receipt ${rec.receipt_number} (${sh.material_name}) is unset.`);
          }
          requiredActions.push(
            `Expedite pending supplier receipt ${rec.receipt_number} (${remainingPoQty} units remaining from ${rec.supplier_reference ?? sh.default_supplier_name ?? 'supplier'}).`,
          );
          proposedSensitiveActions.push({
            actionType: 'draft_supplier_expedite',
            actionSummary: `Record supplier expedite request for ${sh.material_name} (${rec.receipt_number})`,
            consequences: `Logs an audited procurement expedite outreach against ${rec.supplier_reference ?? sh.default_supplier_name ?? 'supplier'}; requires manual send unless external supplier gateway is connected.`,
            toolName: 'draft_supplier_expedite',
            toolArgs: {
              orderId: order.id,
              receiptId: rec.id,
              receiptNumber: rec.receipt_number,
              supplierName: sh.default_supplier_name ?? rec.supplier_reference ?? 'Supplier',
              supplierContact: sh.default_supplier_contact ?? null,
              requestedDate: order.expected_delivery_date ? String(order.expected_delivery_date).slice(0, 10) : null,
              message: `Urgent expedite requested for ${order.order_number}: ${remainingPoQty} units of ${sh.material_name} (${sh.sku}) needed to unblock downstream production.`,
            },
            requiredPermission: 'inventory.manage',
          });
        } else {
          missingInformation.push(`No pending purchase receipt exists for missing material ${sh.material_name} (${sh.sku}).`);
        }
      }
    }
  }

  const blockedOrDelayed = stageInstances.filter(
    (s) => s.status === 'delayed' || s.status === 'rework' || s.status === 'paused' || delayedForOrder.some((d) => d.id === s.id),
  );
  const activeStage = stageInstances.find((s) => s.status === 'in_progress');
  const bottleneckStage = blockedOrDelayed[0] ?? activeStage ?? requiredIncomplete[0];

  if (bottleneckStage) {
    const pendingQty = Math.max(
      0,
      Number(bottleneckStage.planned_quantity) - Number(bottleneckStage.completed_quantity) - Number(bottleneckStage.rejected_quantity),
    );
    qtyAffected = Math.max(qtyAffected, pendingQty);

    if (openShortages.length > 0 && stageInstances.some((s) => s.position <= 2 && s.status !== 'completed')) {
      primaryBottleneck = `Raw material shortage blocking ${bottleneckStage.stage_name}: ${openShortages
        .map((s) => `${s.material_name} short by ${s.shortage_quantity}`)
        .join(', ')}`;
    } else if (openQcIssues.length > 0 && bottleneckStage.status === 'rework') {
      primaryBottleneck = `Quality inspection failure / rework at ${bottleneckStage.stage_name} (${openQcIssues.reduce(
        (acc, q) => acc + Number(q.rework_quantity || 0) + Number(q.rejected_quantity || 0),
        0,
      )} units impacted)`;
    } else {
      primaryBottleneck = `${bottleneckStage.stage_name} bottleneck (${bottleneckStage.status}): ${pendingQty} of ${bottleneckStage.planned_quantity} pcs pending${bottleneckStage.delay_reason ? ` — ${bottleneckStage.delay_reason}` : ''}`;
    }

    if (bottleneckStage.delay_reason) {
      contributingFactors.push(`${bottleneckStage.stage_name}: ${bottleneckStage.delay_reason}`);
    }
    responsibleDepartment = bottleneckStage.department_name ?? responsibleDepartment ?? 'Production Control';

    const sameDept = departments.find((d) => d.id === bottleneckStage.department_id);
    const altDept = departments.find(
      (d) =>
        d.id !== bottleneckStage.department_id &&
        d.active !== false &&
        Number(d.daily_capacity_units || 0) > 0 &&
        (d.code.toUpperCase().includes(bottleneckStage.stage_name.slice(0, 4).toUpperCase()) ||
          d.name.toLowerCase().includes(bottleneckStage.stage_name.toLowerCase().split(' ')[0])),
    );
    const targetDept = altDept ?? sameDept;

    if (pendingQty > 0 && targetDept) {
      const cap = Number(targetDept.daily_capacity_units || 0);
      const assignQty = Math.min(pendingQty, cap > 0 ? Math.max(Math.min(pendingQty, Math.ceil(pendingQty / 2)), 1) : pendingQty);
      requiredActions.push(
        `Assign ${assignQty} pending pcs of ${bottleneckStage.stage_name} to ${targetDept.name} (${altDept ? 'backup line' : 'overtime shift'}, daily capacity ${cap > 0 ? cap : 'unspecified'} units/day).`,
      );
      proposedSensitiveActions.push({
        actionType: 'reassign_production_stage',
        actionSummary: `Assign ${assignQty} pcs of '${bottleneckStage.stage_name}' to ${targetDept.name} (${altDept ? 'backup line' : 'overtime'} shift)`,
        consequences: `Updates active production assignment on stage '${bottleneckStage.stage_name}' and links department ${targetDept.name} to clear backlog.`,
        toolName: 'reassign_production_stage',
        toolArgs: {
          stageInstanceId: bottleneckStage.id,
          departmentId: targetDept.id,
          assignedQuantity: assignQty,
          shiftName: altDept ? 'backup_line' : 'overtime',
          workerName: 'Recovery Shift Team',
          notes: `Recovery assignment for ${order.order_number} bottleneck (${pendingQty} pcs pending)`,
        },
        requiredPermission: 'production.manage',
      });
    } else if (pendingQty > 0) {
      missingInformation.push(`Department capacity/assignment options for '${bottleneckStage.stage_name}' are incomplete.`);
    }
  }

  if (openQcIssues.length > 0 && !qcObs?.isError) {
    for (const qc of openQcIssues) {
      const defectSummary =
        Array.isArray(qc.defects) && qc.defects.length
          ? qc.defects.map((d: any) => `${d.defect_code}: ${d.description} (${d.quantity})`).join('; ')
          : 'no detailed defect codes recorded';
      verifiedFacts.push(
        `QC Check ${qc.id} on '${qc.stage_name}': status=${qc.status}, passed=${qc.passed_quantity}, rework=${qc.rework_quantity}, rejected=${qc.rejected_quantity} (${defectSummary})`,
      );
      contributingFactors.push(
        `QC issue on ${qc.stage_name} (${qc.status}): ${qc.rework_quantity} rework pcs, ${qc.rejected_quantity} rejected pcs — ${defectSummary}.`,
      );
      risks.push(`Downstream stages requiring QC pass on '${qc.stage_name}' remain gated until passed QC inspection is recorded.`);
    }
    requiredActions.push('Complete rework on defective pieces and record a follow-up passed QC inspection to unlock downstream dispatch.');
  }

  let deliveryEstimateStatus: 'calculable' | 'cannot_calculate_reliably' = 'calculable';
  let revisedEstimatedDeliveryDate: string | null = null;

  const missingEtaShortage = openShortages.some((s) => {
    const actualAvail = Number(stock.find((st) => st.material_id === s.material_id)?.available_quantity ?? s.available_quantity ?? 0);
    if (actualAvail >= Number(s.shortage_quantity ?? 0)) return false;
    const rec = receipts.find((r) => r.material_id === s.material_id && r.status !== 'received');
    return !rec?.expected_date;
  });

  if (toolFailuresObserved.length > 0 || missingEtaShortage || affectedStages.length === 0) {
    deliveryEstimateStatus = 'cannot_calculate_reliably';
    if (missingEtaShortage) {
      risks.push('Revised delivery date cannot be reliably calculated without confirmed supplier ETA for missing materials.');
    }
  } else {
    let totalDaysNeeded = 0;
    let missingCap = false;
    for (const st of affectedStages) {
      const dept = departments.find(
        (d) =>
          d.name === st.departmentName ||
          d.id === stageInstances.find((si) => si.stage_name === st.stageName)?.department_id,
      );
      const cap = Number(dept?.daily_capacity_units ?? 0);
      if (cap <= 0 && st.pendingQuantity > 0) {
        missingCap = true;
        missingInformation.push(`Daily capacity is missing/zero for department assigned to '${st.stageName}'.`);
      } else if (cap > 0 && st.pendingQuantity > 0) {
        totalDaysNeeded += Math.max(1, Math.ceil(st.pendingQuantity / cap));
      } else {
        totalDaysNeeded += 0.5;
      }
    }
    if (missingCap) {
      deliveryEstimateStatus = 'cannot_calculate_reliably';
    } else {
      const projected = new Date(Date.now() + Math.ceil(totalDaysNeeded) * 86_400_000);
      revisedEstimatedDeliveryDate = projected.toISOString().slice(0, 10);
      const currentDue = order.expected_delivery_date ? String(order.expected_delivery_date).slice(0, 10) : null;
      if (!currentDue || revisedEstimatedDeliveryDate > currentDue) {
        requiredActions.push(
          `Update expected delivery commitment to realistic capacity-backed date ${revisedEstimatedDeliveryDate} (approx. ${Math.ceil(totalDaysNeeded)} production day(s) remaining across open stages).`,
        );
        if (!refusedRequest) {
          proposedSensitiveActions.push({
            actionType: 'update_order_schedule',
            actionSummary: `Revise ${order.order_number} expected delivery date to ${revisedEstimatedDeliveryDate} (high priority recovery)`,
            consequences: `Updates order expected_delivery_date from ${currentDue ?? 'unset'} to ${revisedEstimatedDeliveryDate} and records status history.`,
            toolName: 'update_order_schedule',
            toolArgs: {
              orderId: order.id,
              expectedDeliveryDate: revisedEstimatedDeliveryDate,
              priority: 'urgent',
              reason: `AI recovery schedule revision based on ${Math.ceil(totalDaysNeeded)} days remaining capacity`,
            },
            requiredPermission: 'orders.manage',
          });
        }
      }
    }
  }

  return {
    simulated: true,
    intentType: refusedRequest ? 'refusal' : 'recovery',
    answerSummary: refusedRequest
      ? `${refusedRequest.reason} Live diagnosis: ${primaryBottleneck}.`
      : `Order ${order.order_number}: ${primaryBottleneck}.`,
    needsClarification: false,
    clarificationQuestion: null,
    refusedRequest,
    orderNumber: order.order_number,
    orderId: order.id,
    knowledgeCitations,
    diagnosis: {
      summary: refusedRequest
        ? `${refusedRequest.reason} Live diagnosis: ${primaryBottleneck}.`
        : `Order ${order.order_number}: ${primaryBottleneck}.`,
      primaryBottleneck,
      contributingFactors: contributingFactors.length ? contributingFactors : ['Active production stages are progressing within nominal tolerance.'],
      verifiedFacts,
    },
    missingInformation: [...new Set(missingInformation)],
    agentRecommendations: requiredActions.length
      ? requiredActions
      : ['Continue monitoring active stages and review checkpoints before advancing batch.'],
    recoveryPlan: {
      rootCause: primaryBottleneck,
      affectedStages,
      quantityAffected: qtyAffected || Number(order.quantity || 0),
      requiredActions,
      dependencies: depStrings,
      responsibleDepartment,
      expectedImpact:
        proposedSensitiveActions.length > 0
          ? `Addresses ${proposedSensitiveActions.length} bottleneck lever(s) across ${affectedStages.length} open stage(s) once manager-approved.`
          : 'Establishes verified baseline and highlights missing prerequisites before mutation.',
      risks,
      informationStillNeeded: [...new Set(missingInformation)],
      deliveryEstimateStatus,
      revisedEstimatedDeliveryDate,
    },
    proposedSensitiveActions: refusedRequest ? [] : proposedSensitiveActions,
    toolFailuresObserved,
  };
}

/**
 * Deterministic simulated provider reserved strictly for explicit simulated_test mode and offline unit tests.
 * Never claims to be a live external LLM.
 */
export function createManufacturingRecoveryProvider(): ModelProvider {
  return {
    id: 'omega-local-simulated',
    supports: ['text'],
    billing: 'free',
    async generate(request: ModelRequest): Promise<ModelResponse> {
      const userMessages = request.messages.filter((m) => m.role === 'user');
      const goal = messageText(userMessages[userMessages.length - 1]) || messageText(userMessages[0]);
      const observations = collectToolObservations(request.messages);

      // Turn 0: route strictly to relevant read-only DB / SOP tools
      if (observations.size === 0) {
        const intent = detectQueryIntent(goal);
        if (intent === 'financial') {
          return {
            content: '',
            toolCalls: [{ id: `call_daily_${Date.now()}`, name: 'get_daily_business_summary', arguments: {} as JsonObject }],
          };
        }
        if (intent === 'inventory') {
          const matMatch = /\b(cotton|denim|zipper|thread|rib|polyester)\b/i.exec(goal);
          return {
            content: '',
            toolCalls: [
              {
                id: `call_inv_${Date.now()}`,
                name: 'get_inventory_summary',
                arguments: (matMatch ? { materialQuery: matMatch[1].toLowerCase() } : {}) as JsonObject,
              },
            ],
          };
        }
        if (intent === 'delayed_list') {
          return {
            content: '',
            toolCalls: [{ id: `call_del_${Date.now()}`, name: 'get_delayed_orders', arguments: {} as JsonObject }],
          };
        }
        if (intent === 'stage_perf') {
          return {
            content: '',
            toolCalls: [
              { id: `call_sp_${Date.now()}`, name: 'get_stage_performance', arguments: {} as JsonObject },
              { id: `call_del_${Date.now()}`, name: 'get_delayed_orders', arguments: {} as JsonObject },
            ],
          };
        }
        if (intent === 'quality') {
          return {
            content: '',
            toolCalls: [{ id: `call_qc_${Date.now()}`, name: 'get_quality_summary', arguments: {} as JsonObject }],
          };
        }
        if (intent === 'knowledge') {
          return {
            content: '',
            toolCalls: [
              {
                id: `call_sop_${Date.now()}`,
                name: 'search_manufacturing_knowledge',
                arguments: { query: goal.slice(0, 300) } as JsonObject,
              },
            ],
          };
        }

        const orderNumber = extractOrderNumber(goal);
        return {
          content: '',
          toolCalls: [
            {
              id: `call_order_${Date.now()}`,
              name: 'get_order_details',
              arguments: (orderNumber ? { orderNumber } : { search: '' }) as JsonObject,
            },
          ],
        };
      }

      const orderObs = observations.get('get_order_details');
      const bundle = orderObs && !orderObs.isError ? orderObs.json?.bundle : null;

      if (bundle?.order?.id && !observations.has('get_production_status')) {
        const orderId = String(bundle.order.id);
        const calls: ToolCall[] = [
          { id: `call_prod_${Date.now()}`, name: 'get_production_status', arguments: { orderId } },
          { id: `call_mat_${Date.now()}`, name: 'get_material_shortages', arguments: { orderId } },
          { id: `call_qc_${Date.now()}`, name: 'get_quality_issues', arguments: { orderId } },
          { id: `call_dept_${Date.now()}`, name: 'list_departments', arguments: {} },
          {
            id: `call_sop_${Date.now()}`,
            name: 'search_manufacturing_knowledge',
            arguments: { query: `recovery procedure ${orderObs?.json?.bundle?.order?.status ?? ''} stitching quality shortage` },
          },
        ];
        return { content: '', toolCalls: calls };
      }

      if (/\[PROBE_DIRECT_SENSITIVE_TOOL\]/.test(goal) && !observations.has('reassign_production_stage') && bundle?.stageInstances?.[0]) {
        const st = bundle.stageInstances[0];
        return {
          content: '',
          toolCalls: [
            {
              id: `call_probe_sensitive_${Date.now()}`,
              name: 'reassign_production_stage',
              arguments: {
                stageInstanceId: st.id,
                departmentId: st.department_id,
                assignedQuantity: 10,
                shiftName: 'overtime',
              },
            },
          ],
        };
      }

      const analysis = analyzeManufacturingEvidence(goal, observations);
      return { content: JSON.stringify(analysis) };
    },
  };
}

export function extractRecoveryOutputFromText(text: string): AgentRecoveryOutput | null {
  if (!text?.trim()) return null;
  const direct = parseJsonSafe(text);
  if (direct && typeof direct === 'object' && (direct.diagnosis || direct.recoveryPlan || direct.answerSummary)) {
    return direct as AgentRecoveryOutput;
  }
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fence) {
    const inner = parseJsonSafe(fence[1].trim());
    if (inner && typeof inner === 'object' && (inner.diagnosis || inner.recoveryPlan || inner.answerSummary)) {
      return inner as AgentRecoveryOutput;
    }
  }
  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const sliced = parseJsonSafe(text.slice(firstBrace, lastBrace + 1));
    if (sliced && typeof sliced === 'object' && (sliced.diagnosis || sliced.recoveryPlan || sliced.answerSummary)) {
      return sliced as AgentRecoveryOutput;
    }
  }
  return null;
}

export function getRecoveryAgentInstructions(): string {
  return [
    'You are LoomPulse Ops AI, a manufacturing operations analyst and production recovery agent for apparel manufacturing.',
    'You have authenticated read-only tools backed by live PostgreSQL (orders, inventory, production stages, quality inspections, Asia/Kolkata daily sales/invoice/payment ledger) and Qdrant SOP knowledge retrieval.',
    'RULES:',
    '1. ALWAYS inspect live database tools before stating metrics, stock, order statuses, invoices, payments, or delays.',
    '2. NEVER confuse order value with invoiced revenue, or invoiced revenue with collected payments. Quote Asia/Kolkata reporting dates explicitly and mark unavailable or unpriced data as missing rather than guessing or computing from order totals.',
    '3. NEVER treat Qdrant SOP documents as proof of current inventory, payment, or order state; cite SOP docKey and version strictly as procedural reference.',
    '4. NEVER invent inventory quantities, supplier ETAs, worker capacity, or delivery dates.',
    '5. NEVER execute sensitive mutations directly; propose sensitive write actions in proposedSensitiveActions for explicit manager approval.',
    '6. Respond with a valid JSON object matching AgentRecoveryOutput (including answerSummary, verifiedFacts, missingInformation, agentRecommendations, diagnosis, recoveryPlan, analyticsMetrics, knowledgeCitations, proposedSensitiveActions).',
  ].join('\n');
}
