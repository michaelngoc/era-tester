/**
 * Seed kịch bản Tester Hub cho "Đồng bộ hoá đơn và deal ErawebX sang Gem One" (PR manage#2455, docs era-document-developer#748).
 * Chạy: `node scripts/seed_gemone_billing.cjs` (cần `npm ci` trước; đọc tester/.env.local như inspect_db.cjs). `--dry` chỉ in số lượng.
 * Idempotent: module tìm theo (project, tên), flow theo (module, title), case theo (module, title); chạy lại không nhân đôi.
 * Case mới: status NEW, actual_result NULL (chưa chạy), insert bằng SQL nên KHÔNG gửi email báo lỗi.
 * Mọi case của module phải chạy được trên mã của đợt phát hành (Git Impact đưa cả module vào VERIFY).
 */
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const DRY = process.argv.includes('--dry');
const env = {};
fs.readFileSync(path.join(__dirname, '..', '.env.local'), 'utf8').split(/\r?\n/).forEach((line) => {
  const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
  if (m) {
    let v = m[2] || '';
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    env[m[1]] = v;
  }
});
const pool = new Pool({
  host: env.PGHOST,
  port: Number(env.PGPORT) || 5432,
  database: env.PGDATABASE || 'eraweb_master',
  user: env.ERA_TESTER_USER,
  password: env.ERA_TESTER_PASSWORD,
  ssl: env.PG_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  options: `-c search_path="${env.PG_SCHEMA || 'era_tester'}"`,
});

const MODULE = {
  name: 'ErawebX billing: đồng bộ hoá đơn và deal sang Gem One',
  file_patterns: [
    'src/lib/server/gemone/billing.ts',
    'src/lib/server/gemone/client.ts',
    'src/features/platform-settings/catalog.ts',
    'src/lib/server/billing/payments.ts',
    'src/app/api/billing/invoices/route.ts',
    'scripts/migrations/282_master_billing_gemone_sync.sql',
  ],
};

const c = (title, input, output, expected, priority = 'MEDIUM') => ({ title, input, output, expected, priority });

const FLOWS = [
  {
    title: 'Cấu hình hai khoá Gem One (/developer > Cấu hình hệ thống > CRM)',
    nodes: [
      ['a1-keys', 'Bước 1: Hai ô khoá API', 'catalog.ts: gemone.api_key (tạo khách) và gemone.billing_api_key (deal + hoá đơn), cả hai secret, lưu mã hoá, GET chỉ trả configured'],
      ['a2-fallback', 'Bước 2: Khoá hoá đơn không dùng khoá khách làm dự phòng', 'getGemOneBillingApiKey (client.ts): DB mã hoá, rồi env GEMONE_BILLING_API_KEY, rỗng = không đồng bộ'],
    ],
    cases: {
      'a1-keys': [
        c('[Luồng chính] Thấy hai ô khoá riêng, nhãn rõ', 'Đăng nhập developer, /developer, Cấu hình hệ thống, nhóm CRM', 'Hai ô "Khoá API Gem One: tạo khách (lead)" và "tạo deal và hoá đơn"', 'Hai khoá tách nhau; lưu một ô không đổi ô kia', 'HIGH'),
        c('[Bảo mật] Giá trị khoá không lộ ra màn hình hay API', 'Lưu một khoá hoá đơn, tải lại trang, xem phản hồi GET', 'Chỉ có trạng thái đã cấu hình, không có giá trị khoá', 'Khoá không xuất hiện ở UI, GET hay log', 'CRITICAL'),
        c('[Rỗng] Lưu giá trị rỗng', 'Gửi khoá hoá đơn rỗng', 'Bị từ chối (xoá khoá dùng giá trị null / nút xoá)', 'Không lưu chuỗi rỗng', 'MEDIUM'),
        c('[Biên] Khoá dài hơn 200 ký tự', 'Nhập 201 ký tự', 'Bị từ chối', 'Không lưu', 'LOW'),
      ],
      'a2-fallback': [
        c('[Bảo mật] Chỉ có khoá tạo khách, chưa có khoá hoá đơn', 'Đặt gemone.api_key, để trống khoá hoá đơn và env GEMONE_BILLING_API_KEY; tạo hoá đơn gia hạn', 'Không có lời gọi nào tới /crm/deals hay /crm/invoices', 'Hoá đơn ERA vẫn tạo bình thường, không lỗi', 'CRITICAL'),
        c('[Luồng chính] Khoá hoá đơn từ env khi DB trống', 'Chỉ đặt env GEMONE_BILLING_API_KEY', 'Đồng bộ chạy bằng khoá env', 'DB mã hoá thắng env khi có cả hai', 'MEDIUM'),
        c('[Lỗi] Không giải mã được khoá đã lưu', 'Đổi CREDENTIAL_ENCRYPTION_KEY', 'Ghi log cảnh báo, dùng env', 'Không throw, không làm hỏng tạo hoá đơn', 'MEDIUM'),
      ],
    },
  },
  {
    title: 'Tạo hoá đơn ErawebX: lead, deal, hoá đơn bên Gem One',
    nodes: [
      ['b1-create', 'Bước 1: Tạo hoá đơn (mua suất, gia hạn)', 'POST /api/billing/invoices: sau khi ghi era_billing, after() chạy runGemOneBillingCreate'],
      ['b2-lead', 'Bước 2: Tìm hoặc tạo lead', 'resolveLeadId: tra bằng khoá hoá đơn, chưa có thì tạo bằng khoá tạo khách'],
      ['b3-deal', 'Bước 3: Tạo deal', 'POST /crm/deals/ status open, services khi tra được item và đơn vị'],
      ['b4-invoice', 'Bước 4: Tạo hoá đơn Gem One', 'POST /crm/invoices/ kèm dealId, dòng itemId theo tên gói, lưu gemone_deal_id và gemone_invoice_id'],
    ],
    cases: {
      'b1-create': [
        c('[Luồng chính] Hoá đơn gia hạn tạo xong thì có deal và hoá đơn bên Gem One', 'Khách tạo hoá đơn gia hạn 1 năm gói có item cùng tên ở Gem One', 'Trả lời tạo hoá đơn không chậm thêm; sau vài giây era_billing có gemone_deal_id và gemone_invoice_id', 'Deal status open, hoá đơn có dealId, số lượng, đơn giá, thuế 10 khớp ERA', 'CRITICAL'),
        c('[Luồng chính] Hoá đơn mua suất cũng đồng bộ', 'Tạo hoá đơn erawebx_create', 'Cùng kết quả như gia hạn', 'Cả hai loại hoá đơn đều đồng bộ', 'HIGH'),
        c('[Lỗi] Gem One lỗi 5xx hoặc quá hạn', 'Chặn mạng tới Gem One rồi tạo hoá đơn', 'Hoá đơn ERA tạo bình thường, link thanh toán mở được; log có cảnh báo, thử lại 3 lần', 'Lỗi Gem One không làm hỏng tạo hoá đơn', 'CRITICAL'),
        c('[Hiệu năng] Tạo hai hoá đơn liên tiếp', 'Tạo hai hoá đơn trong vài giây', 'Mỗi hoá đơn có deal riêng', 'Không trùng deal, không vượt giới hạn ghi 30/phút của khoá', 'MEDIUM'),
      ],
      'b2-lead': [
        c('[Luồng chính] Khách đã có lead', 'Khách đã đăng ký và có lead (email hoặc điện thoại)', 'Deal gắn đúng lead cũ, không tạo lead mới', 'Không nhân đôi lead', 'HIGH'),
        c('[Rỗng] Chưa có lead', 'Khách mới chưa có lead bên Gem One', 'Lead được tạo bằng khoá tạo khách rồi mới tạo deal', 'Deal luôn có leadId hợp lệ', 'HIGH'),
        c('[Lỗi] Không tạo được lead', 'Khoá tạo khách sai', 'Không tạo deal, log cảnh báo, thử lại sau', 'Không có deal mồ côi', 'MEDIUM'),
      ],
      'b3-deal': [
        c('[Luồng chính] Deal kèm dịch vụ khi tra được item', 'Item cùng tên gói có đơn vị "năm"', 'Deal có services một dòng: item, unit, quantity, unitPrice, tax', 'Dữ liệu lấy từ ERA', 'HIGH'),
        c('[Rỗng] Không có item cùng tên gói', 'Gem One không có item', 'Vẫn tạo deal không có services, bỏ hoá đơn, ghi log', 'Thiếu phần nào bỏ phần đó, không chặn', 'HIGH'),
        c('[Lỗi] Gem One trả 4xx', 'Dữ liệu bị từ chối (400)', 'Không thử lại vô hạn, không ghi id', 'Dừng, ghi log', 'MEDIUM'),
      ],
      'b4-invoice': [
        c('[Luồng chính] Hoá đơn Gem One gắn deal', 'Tạo hoá đơn gia hạn', 'Hoá đơn Gem One có dealId, issuedDate hôm nay, notes "Hoá đơn ERA #id"', 'Mở deal trên Gem One thấy hoá đơn', 'HIGH'),
        c('[Biên] Phương thức chuyển khoản tay', 'Chọn chuyển khoản', 'paymentMethod = bank_transfer; PayOS thì không gửi trường này', 'API công khai chỉ nhận bank_transfer hoặc cash', 'MEDIUM'),
        c('[Bảo mật] Chạy lại không tạo trùng', 'Chạy đồng bộ lại cho hoá đơn đã có id', 'Không có lời gọi POST mới', 'Idempotent nhờ gemone_deal_id và gemone_invoice_id', 'HIGH'),
      ],
    },
  },
  {
    title: 'Hoá đơn ERA đã trả: hoá đơn paid, deal won',
    nodes: [
      ['c1-paid', 'Bước 1: Thanh toán xong', 'settleInvoicePaid commit rồi runGemOneBillingPaid'],
      ['c2-late', 'Bước 2: Chưa đồng bộ lúc tạo', 'syncGemOneBillingPaid tạo bù deal và hoá đơn trước khi báo paid'],
    ],
    cases: {
      'c1-paid': [
        c('[Luồng chính] Trả PayOS thành công', 'Khách trả hoá đơn gia hạn bằng PayOS (hoặc nhân viên xác nhận chuyển khoản)', 'Hoá đơn Gem One status paid, notes chứa mã giao dịch; deal won', 'Gem One khớp trạng thái ERA', 'CRITICAL'),
        c('[Lỗi] Gem One lỗi khi báo paid', 'Chặn mạng lúc thanh toán', 'Hoá đơn ERA vẫn paid, website vẫn được gia hạn; log lỗi sau 3 lần thử', 'Không bao giờ hoàn tác thanh toán', 'CRITICAL'),
        c('[Bảo mật] Thiếu khoá hoá đơn', 'Không đặt khoá hoá đơn', 'Không gọi Gem One', 'Thanh toán không bị ảnh hưởng', 'HIGH'),
      ],
      'c2-late': [
        c('[Luồng chính] Hoá đơn tạo trước khi bật khoá', 'Tạo hoá đơn khi chưa có khoá, bật khoá, rồi trả', 'Deal và hoá đơn được tạo bù rồi chuyển paid và won', 'era_billing có hai id sau khi trả', 'HIGH'),
        c('[Biên] Item không có trên Gem One', 'Không có item cùng tên gói', 'Deal tạo, chuyển won; không có hoá đơn Gem One để đánh paid', 'Không lỗi, ghi log', 'MEDIUM'),
      ],
    },
  },
];

async function main() {
  const total = FLOWS.reduce((n, f) => n + Object.values(f.cases).reduce((m, a) => m + a.length, 0), 0);
  console.log(`Module: ${MODULE.name}\nFlow: ${FLOWS.length}, case: ${total}`);
  if (DRY) return;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const proj = await client.query("SELECT id FROM era_tester_projects WHERE github_repo = 'michaelngoc/eraweb4-manage' LIMIT 1");
    if (!proj.rows.length) throw new Error('Không có project với github_repo michaelngoc/eraweb4-manage');
    const projectId = proj.rows[0].id;
    const users = await client.query("SELECT id, role FROM era_tester_users WHERE status = 'ACTIVE' ORDER BY id");
    if (!users.rows.length) throw new Error('Không có user ACTIVE');
    const testers = users.rows.filter((u) => ['QA', 'QC', 'TESTER'].includes(u.role)).map((u) => u.id);
    const creator = (users.rows.find((u) => ['QA', 'QC', 'TESTER', 'LEADER', 'PM', 'CTO', 'SUPER_ADMIN'].includes(u.role)) || users.rows[0]).id;
    const assignees = testers.length ? testers : [creator];

    let mod = await client.query('SELECT id FROM era_tester_modules WHERE project_id = $1 AND name = $2 AND is_deleted IS NOT TRUE', [projectId, MODULE.name]);
    let moduleId;
    if (mod.rows.length) {
      moduleId = mod.rows[0].id;
      await client.query('UPDATE era_tester_modules SET file_patterns = $2, assigned_testers = $3 WHERE id = $1', [moduleId, MODULE.file_patterns, assignees]);
    } else {
      const ins = await client.query(
        'INSERT INTO era_tester_modules (project_id, name, file_patterns, assigned_testers, sort_order) VALUES ($1, $2, $3, $4, 100) RETURNING id',
        [projectId, MODULE.name, MODULE.file_patterns, assignees]
      );
      moduleId = ins.rows[0].id;
    }

    const created = [];
    for (const f of FLOWS) {
      const nodes = f.nodes.map(([id, title, description], i) => ({ id, type: 'testStep', position: { x: 50 + i * 320, y: 140 }, data: { title, description } }));
      const edges = f.nodes.slice(1).map(([id], i) => ({ id: `e-${f.nodes[i][0]}-${id}`, source: f.nodes[i][0], target: id }));
      const ex = await client.query('SELECT id FROM era_tester_flows WHERE module_id = $1 AND title = $2 AND is_deleted IS NOT TRUE', [moduleId, f.title]);
      let flowId;
      if (ex.rows.length) {
        flowId = ex.rows[0].id;
        await client.query('UPDATE era_tester_flows SET nodes = $2::jsonb, edges = $3::jsonb WHERE id = $1', [flowId, JSON.stringify(nodes), JSON.stringify(edges)]);
      } else {
        const ins = await client.query('INSERT INTO era_tester_flows (module_id, title, nodes, edges) VALUES ($1, $2, $3::jsonb, $4::jsonb) RETURNING id', [moduleId, f.title, JSON.stringify(nodes), JSON.stringify(edges)]);
        flowId = ins.rows[0].id;
      }
      for (const [nodeId, list] of Object.entries(f.cases)) {
        if (!f.nodes.some((n) => n[0] === nodeId)) throw new Error(`node ${nodeId} không có trong flow`);
        for (const k of list) {
          const dup = await client.query('SELECT id FROM era_tester_cases WHERE module_id = $1 AND title = $2 AND is_deleted IS NOT TRUE', [moduleId, `${nodeId.toUpperCase()} ${k.title}`]);
          if (dup.rows.length) continue;
          const r = await client.query(
            `INSERT INTO era_tester_cases (module_id, flow_id, node_id, title, input_data, output_data, expected_result, actual_result, status, priority, assigned_to, created_by)
             VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, 'NEW', $8, $9, $10) RETURNING id`,
            [moduleId, flowId, nodeId, `${nodeId.toUpperCase()} ${k.title}`, k.input, k.output, k.expected, k.priority, assignees[0], creator]
          );
          created.push(r.rows[0].id);
        }
      }
    }
    await client.query('COMMIT');
    console.log(`Module ${moduleId}: tạo ${created.length} case mới. ID: ${created.join(', ')}`);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});

