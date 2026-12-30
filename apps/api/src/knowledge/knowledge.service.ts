import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { QdrantClient } from '@qdrant/js-client-rest';
import { AuditService } from '../audit/audit.service';
import { AppConfig } from '../config/env.config';
import { APP_CONFIG } from '../database/database.module';
import { DatabaseService } from '../database/database.service';
import { IngestKnowledgeDto, SearchKnowledgeDto } from './knowledge.dto';

export interface KnowledgeSearchHit {
  id: string;
  score: number;
  docKey: string;
  title: string;
  category: string;
  version: string;
  sourceType: string;
  chunkIndex: number;
  text: string;
}

export const APPAREL_DEFAULT_SOPS: IngestKnowledgeDto[] = [
  {
    docKey: 'SOP-CUT-01',
    title: 'Cutting Room Marker Efficiency & Fabric Relaxation SOP',
    category: 'cutting',
    version: '2.1',
    content:
      'All knitted cotton jersey rolls (e.g., 240 GSM combed cotton) must relax unrolled on cutting tables for at least 12 hours before marker spreading to prevent shrinkage skew. Cutting tolerance on collar plackets and armholes is +/- 1.5 mm. Never release a partial fabric bundle without stores reservation sign-off.',
  },
  {
    docKey: 'SOP-STITCH-02',
    title: 'Stitching Line Bottleneck Recovery & Flatlock Machine Escalation',
    category: 'stitching',
    version: '1.4',
    content:
      'If two or more flatlock or lockstitch stations fail on Stitching Line A and queue backlog exceeds 50% of daily line capacity (220 pcs/day), Shift Supervisors must escalate reassignment of remaining WIP bundles to Backup Stitching Line B (350 pcs/day) with line-lead balancing and first-piece QC re-verification.',
  },
  {
    docKey: 'SOP-OVER-03',
    title: 'Overlock Seam Tension & Sleeve Join Calibration SOP',
    category: 'overlock',
    version: '1.2',
    content:
      'French terry and heavy knit sleeves require 4-thread overlock differential feed 1.2 with needle tension balanced to eliminate puckering or seam skip (defect code OVER-TENSION). Rework bundles failing seam tension must isolate 100% of affected lot units for unstitching and re-overlocking before pressing.',
  },
  {
    docKey: 'SOP-FINISH-PACK-04',
    title: 'Thread Cutting, Steam Pressing & Carton Packing Checklist',
    category: 'packing',
    version: '1.0',
    content:
      'Garments may enter steam pressing and final carton packing only after thread trimming confirms zero loose thread ends > 3 mm and inline QC hold tickets are cleared. Each export carton must match buyer PO barcode, size ratio, and dry weight tolerance before staging at Dispatch Bay.',
  },
  {
    docKey: 'SOP-QC-05',
    title: 'Inline & Final Quality Inspection Hold and Rework Protocol',
    category: 'quality',
    version: '2.0',
    content:
      'Any inspection batch exhibiting major seam defects (STITCH-SKIP, OVER-TENSION) triggers an automatic qc_hold status on downstream production progression. Rework garments must pass a fresh 100% reinspection with zero remaining major defects before QC Lead signs completion.',
  },
  {
    docKey: 'SOP-MAT-06',
    title: 'Raw Material Receipt Verification & Zero-Stock Policy',
    category: 'material_handling',
    version: '1.3',
    content:
      'Stores personnel must log every physical GRN against supplier PO quantities before updating warehouse available balances. Planners and AI recovery agents must never allocate stock not confirmed in inventory_items, and missing supplier ETAs must be escalated with PO number rather than assumed.',
  },
];

function deterministicPointUuid(orgId: string, docKey: string, version: string, chunkIndex: number): string {
  const hex = createHash('sha256')
    .update(`${orgId}:${docKey}:${version}:${chunkIndex}`)
    .digest('hex')
    .slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function chunkText(text: string, maxChars = 700): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const paragraphs = clean.split(/\n{2,}/);
  const chunks: string[] = [];
  let buf = '';
  for (const p of paragraphs) {
    if ((buf + '\n\n' + p).length > maxChars && buf) {
      chunks.push(buf.trim());
      buf = p;
    } else {
      buf = buf ? `${buf}\n\n${p}` : p;
    }
  }
  if (buf.trim()) chunks.push(buf.trim());
  return chunks;
}

@Injectable()
export class KnowledgeService {
  private readonly logger = new Logger(KnowledgeService.name);
  private customClient: any = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly db: DatabaseService,
    private readonly audit: AuditService,
  ) {}

  setTestClient(client: any) {
    this.customClient = client;
  }

  getStatus() {
    const configured = Boolean(this.config.qdrantUrl && this.config.qdrantApiKey);
    return {
      configured,
      urlPresent: Boolean(this.config.qdrantUrl),
      apiKeyPresent: Boolean(this.config.qdrantApiKey),
      collection: this.config.qdrantCollection,
      inferenceModel: this.config.qdrantInferenceModel,
      vectorDimension: 384,
      distance: 'Cosine',
      note: configured
        ? `Qdrant configured (${this.config.qdrantCollection}) using Qdrant Cloud Inference (${this.config.qdrantInferenceModel})`
        : 'QDRANT_URL / QDRANT_API_KEY not set — SOP semantic retrieval disabled until configured cleanly in .env',
    };
  }

  private getClient(): QdrantClient {
    if (this.customClient) return this.customClient;
    if (!this.config.qdrantUrl || !this.config.qdrantApiKey) {
      throw new ServiceUnavailableException('Qdrant credentials (QDRANT_URL, QDRANT_API_KEY) are not configured.');
    }
    return new QdrantClient({
      url: this.config.qdrantUrl,
      apiKey: this.config.qdrantApiKey,
      timeout: 15_000,
      checkCompatibility: false,
    });
  }

  async ensureCollection(): Promise<{ collection: string; created: boolean }> {
    const client = this.getClient();
    const col = this.config.qdrantCollection;
    let created = false;
    try {
      await client.getCollection(col);
    } catch {
      await client.createCollection(col, {
        vectors: {
          size: 384,
          distance: 'Cosine',
        },
      });
      created = true;
    }

    for (const field of ['organization_id', 'category', 'doc_key']) {
      try {
        await client.createPayloadIndex(col, {
          field_name: field,
          field_schema: 'keyword',
          wait: true,
        });
      } catch {
        // index may already exist
      }
    }
    return { collection: col, created };
  }

  async ingestDocument(orgId: string, userId: string, dto: IngestKnowledgeDto) {
    const version = dto.version?.trim() || '1.0';
    const docKey = dto.docKey.trim().toUpperCase();
    const sourceType = dto.sourceType?.trim() || 'sop_markdown';
    const chunks = chunkText(dto.content);
    const contentHash = createHash('sha256').update(dto.content.trim()).digest('hex');

    let qdrantSynced = false;
    let syncNote = 'Stored metadata in PostgreSQL; Qdrant credentials not set.';

    if (this.customClient || (this.config.qdrantUrl && this.config.qdrantApiKey)) {
      const client = this.getClient();
      await this.ensureCollection();
      const points = chunks.map((text, idx) => ({
        id: deterministicPointUuid(orgId, docKey, version, idx),
        vector: {
          text,
          model: this.config.qdrantInferenceModel,
        } as any,
        payload: {
          organization_id: orgId,
          doc_key: docKey,
          title: dto.title.trim(),
          category: dto.category,
          version,
          source_type: sourceType,
          chunk_index: idx,
          content_hash: contentHash,
          text,
          updated_at: new Date().toISOString(),
        },
      }));
      await client.upsert(this.config.qdrantCollection, {
        wait: true,
        points,
      });
      qdrantSynced = true;
      syncNote = `Indexed ${chunks.length} chunk(s) into Qdrant collection '${this.config.qdrantCollection}'.`;
    }

    let docRow: any = null;
    if (this.db.getSchemaCapabilities().hasKnowledgeRegistry) {
      docRow = await this.db.withTenantTx(orgId, async (pgClient) => {
        const row = (
          await pgClient.query(
            `INSERT INTO knowledge_documents (
               organization_id, doc_key, title, category, version, source_type,
               content_hash, chunk_count, qdrant_collection, qdrant_synced, raw_content, created_by_user_id
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
             ON CONFLICT (organization_id, doc_key, version)
             DO UPDATE SET title = EXCLUDED.title,
                           category = EXCLUDED.category,
                           content_hash = EXCLUDED.content_hash,
                           chunk_count = EXCLUDED.chunk_count,
                           qdrant_synced = EXCLUDED.qdrant_synced,
                           raw_content = EXCLUDED.raw_content,
                           updated_at = now()
             RETURNING id, organization_id, doc_key, title, category, version, chunk_count, qdrant_synced, created_at, updated_at`,
            [
              orgId,
              docKey,
              dto.title.trim(),
              dto.category,
              version,
              sourceType,
              contentHash,
              chunks.length,
              this.config.qdrantCollection,
              qdrantSynced,
              dto.content.trim(),
              userId,
            ],
          )
        ).rows[0];

        await this.audit.logInTx(pgClient, orgId, {
          actorType: 'user',
          actorUserId: userId,
          action: 'knowledge_document.ingested',
          resourceType: 'knowledge_document',
          resourceId: row.id,
          status: 'success',
          details: { docKey, version, chunkCount: chunks.length, qdrantSynced },
        });
        return row;
      });
    } else {
      await this.audit.log(orgId, {
        actorType: 'user',
        actorUserId: userId,
        action: 'knowledge_document.ingested',
        resourceType: 'knowledge_document',
        resourceId: randomUUID(),
        status: qdrantSynced ? 'success' : 'pending_approval',
        details: { docKey, version, chunkCount: chunks.length, qdrantSynced, registryNote: '0004 migration pending' },
      });
    }

    return {
      document: docRow ?? { doc_key: docKey, title: dto.title.trim(), category: dto.category, version, chunk_count: chunks.length },
      qdrantSynced,
      syncNote,
    };
  }

  async seedDefaultSops(orgId: string, userId: string) {
    const results = [];
    for (const sop of APPAREL_DEFAULT_SOPS) {
      results.push(await this.ingestDocument(orgId, userId, sop));
    }
    return {
      seededCount: results.length,
      qdrantSyncedCount: results.filter((r) => r.qdrantSynced).length,
      items: results,
    };
  }

  async listDocuments(orgId: string) {
    if (!this.db.getSchemaCapabilities().hasKnowledgeRegistry) {
      return {
        registryInitialized: false,
        status: this.getStatus(),
        documents: [],
        note: 'knowledge_documents table requires migration 0004_financial_and_knowledge.',
      };
    }
    const docs = await this.db.tenant(
      orgId,
      `SELECT id, doc_key, title, category, version, source_type, chunk_count, qdrant_collection, qdrant_synced, created_at, updated_at
       FROM knowledge_documents
       ORDER BY doc_key ASC, version DESC`,
    );
    return {
      registryInitialized: true,
      status: this.getStatus(),
      documents: docs,
    };
  }

  async searchSop(orgId: string, dto: SearchKnowledgeDto): Promise<{
    configured: boolean;
    source: string;
    collection: string;
    results: KnowledgeSearchHit[];
    note?: string;
  }> {
    if (!this.customClient && (!this.config.qdrantUrl || !this.config.qdrantApiKey)) {
      return {
        configured: false,
        source: 'qdrant_unconfigured',
        collection: this.config.qdrantCollection,
        results: [],
        note: 'Qdrant credentials (QDRANT_URL, QDRANT_API_KEY) are not configured; cannot perform vector SOP retrieval.',
      };
    }

    const client = this.getClient();
    const mustFilters: Array<Record<string, unknown>> = [
      { key: 'organization_id', match: { value: orgId } },
    ];
    if (dto.category) {
      mustFilters.push({ key: 'category', match: { value: dto.category } });
    }

    const threshold = dto.scoreThreshold ?? 0.25;
    const limit = dto.limit ?? 4;

    try {
      const response = await client.query(this.config.qdrantCollection, {
        query: {
          text: dto.query.trim(),
          model: this.config.qdrantInferenceModel,
        } as any,
        filter: { must: mustFilters } as any,
        limit,
        score_threshold: threshold,
        with_payload: true,
      });

      const points = Array.isArray((response as any)?.points) ? (response as any).points : [];
      const hits: KnowledgeSearchHit[] = points
        .filter((p: any) => p?.payload?.organization_id === orgId)
        .map((p: any) => ({
          id: String(p.id),
          score: Number(p.score ?? 0),
          docKey: String(p.payload?.doc_key ?? ''),
          title: String(p.payload?.title ?? ''),
          category: String(p.payload?.category ?? ''),
          version: String(p.payload?.version ?? ''),
          sourceType: String(p.payload?.source_type ?? ''),
          chunkIndex: Number(p.payload?.chunk_index ?? 0),
          text: String(p.payload?.text ?? ''),
        }));

      return {
        configured: true,
        source: 'qdrant_cloud_inference',
        collection: this.config.qdrantCollection,
        results: hits,
        note:
          hits.length === 0
            ? `No SOP documents in organization '${orgId}' matched above relevance threshold ${threshold}.`
            : undefined,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Qdrant SOP search failed: ${msg}`);
      return {
        configured: true,
        source: 'qdrant_error',
        collection: this.config.qdrantCollection,
        results: [],
        note: `Qdrant search failed: ${msg}`,
      };
    }
  }
}
