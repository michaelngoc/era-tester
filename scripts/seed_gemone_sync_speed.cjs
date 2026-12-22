/**
 * Seed kịch bản Tester Hub cho "Tăng tốc đồng bộ ERA → Gem One": lô liên tiếp + chạy song song, bỏ qua dữ liệu không đổi (hash),
 * đổi workspace, khoá chống tạo trùng, trạng thái "bỏ qua", hạn thanh toán ISO +07:00, đo thời gian từng bước (manage, nhánh perf/gemone-sync-speed).
 * Chạy: `node scripts/seed_gemone_sync_speed.cjs` (cần `npm ci` trước; đọc era-tester/.env.local như inspect_db.cjs). `--dry` chỉ in số lượng.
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
  name: 'Đồng bộ Gem One: tốc độ, bỏ qua dữ liệu không đổi, chống tạo trùng',
  file_patterns: [
    'src/features/crm-sync/server/outbox.ts',
    'src/features/crm-sync/server/adapters/gemone.ts',
    'src/features/crm-sync/server/adapters/types.ts',
    'src/lib/server/gemone/lock.ts',
    'src/lib/server/gemone/lead.ts',
    'src/lib/server/gemone/client.ts',
    'src/lib/server/gemone/billing.ts',
    'src/lib/server/jobs/crmSyncJob.ts',
    'src/lib/shared/gemone-payment.ts',
    'src/lib/validations/crm-sync.ts',
    'src/app/api/settings/crm-sync/resend/route.ts',
    'scripts/migrations/295_master_crm_sync_map_hash.sql',
  ],
};

const c = (title, input, output, expected, priority = 'MEDIUM') => ({ title, input, output, expected, priority });

const FLOWS = [
  {
    title: 'Gửi hàng chờ nhanh: lô liên tiếp, song song, rate limit',
    nodes: [
      ['a1-batches', 'Bước 1: Nhiều lô trong một lượt job', 'outbox.ts processCrmSyncOutboxUntil + crmSyncJob.ts: lô còn đầy thì nhận tiếp, mỗi site tối đa 15 giây một lượt, job tối đa 10 phút'],
      ['a2-parallel', 'Bước 2: Chạy song song trong lô', 'outbox.ts processCrmSyncOutbox: CRM_SYNC_CONCURRENCY (mặc định 4, tối đa 8), đoạn cùng (đích, loại) chạy song song, thứ tự category → unit → product → customer → order'],
      ['a3-ratelimit', 'Bước 3: Gặp 429', 'client.ts retryDelayMs: thử lại tối đa 3 lần theo Retry-After (trần 10 giây); outbox.ts hạ về tuần tự cho phần còn lại của lô'],
    ],
    cases: {
      'a1-batches': [
        c('[Luồng chính] 100 đơn trong hàng chờ được gửi hết trong vài lượt, không đợi từng chu kỳ 60 giây', 'Site dev có đích Gem One bật Đơn hàng; bấm Đồng bộ cho 100 đơn (sandbox). Mở nhật ký đồng bộ', 'Các dòng chuyển pending → done liên tục', 'Sau vài chục giây phần lớn dòng là done; log "[crm-sync] lô" có claimed/done/ms', 'HIGH'),
        c('[Biên] Hàng chờ rỗng', 'Không có dòng pending; chờ một chu kỳ job', 'Không có lượt gửi', 'Job kết thúc nhanh, không lỗi, không vòng lặp vô hạn', 'MEDIUM'),
        c('[Biên] Nhiều site cùng có việc', 'Hai site dev cùng xếp hàng 50 đơn', 'Cả hai site đều tiến triển (mỗi site một khoảng 15 giây rồi nhường)', 'Không site nào bị bỏ đói; CRM_SYNC_SITES_CONCURRENCY giới hạn số site cùng lúc', 'MEDIUM'),
        c('[Lỗi] Một site lỗi DB giữa chừng', 'Tạm khoá quyền bảng era_crm_sync_outbox của một site', 'Site đó ghi log "lượt gửi lỗi", site khác vẫn gửi', 'Job không dừng, `failed` chứa đúng site lỗi', 'MEDIUM'),
        c('[Hiệu năng] Job không chồng lượt', 'Gọi runCrmSyncJob hai lần liền khi lần đầu còn chạy', 'Lần hai trả ngay (running)', 'Không gửi trùng việc', 'MEDIUM'),
      ],
      'a2-parallel': [
        c('[Luồng chính] Lô 20 đơn chạy tối đa 4 việc cùng lúc', 'Bật CRM_SYNC_TRACE=1, xếp 20 đơn mới, theo dõi số request đồng thời tới Gem One', 'Tối đa 4 request cùng lúc', 'Thời gian lô giảm rõ so với tuần tự; không đơn nào lỗi mới', 'HIGH'),
        c('[Biên] CRM_SYNC_CONCURRENCY=1 giữ hành vi tuần tự', 'Đặt env =1, xếp 10 đơn', 'Từng đơn lần lượt', 'Kết quả giống bản trước, thứ tự theo id', 'MEDIUM'),
        c('[Biên] CRM_SYNC_CONCURRENCY=99 bị kẹp về 8; "abc" hoặc 0 về 4', 'Đặt các giá trị lần lượt', 'Mức song song thực tế', 'Không vượt 8, không về 0', 'MEDIUM'),
        c('[Luồng chính] Thứ tự phụ thuộc: đơn đi sau sản phẩm và khách của chính lô đó', 'Xếp một sản phẩm mới, một khách mới và đơn mua sản phẩm đó cho khách đó', 'Đơn được gửi sau sản phẩm và khách', 'Hoá đơn Gem One có đúng item, đúng lead, không tạo item thừa từ dòng đơn', 'HIGH'),
        c('[Luồng chính] Hai đơn của cùng một khách mới gửi song song chỉ ra một lead', 'Xếp hai đơn của khách chưa có lead cùng lúc', 'Hai hoá đơn', 'Gem One chỉ có một lead cho khách đó', 'HIGH'),
        c('[Hiệu năng] Đơn đã thanh toán qua payOS: số lời gọi mỗi đơn', 'Đồng bộ 1 đơn đã thanh toán, bật CRM_SYNC_TRACE=1', 'Log "[crm-sync] bước" có stepsMs lead/items/invoice/paid', 'Có đủ các bước, tổng ms hợp lý', 'LOW'),
      ],
      'a3-ratelimit': [
        c('[Lỗi] Gem One trả 429 kèm Retry-After: 2', 'Giả lập (proxy hoặc test) trả 429 hai lần rồi 200', 'Yêu cầu thành công ở lần thứ ba', 'Có chờ ~2 giây mỗi lần, đơn vẫn done, không tạo trùng', 'HIGH'),
        c('[Lỗi] 429 liên tục', 'Giả lập 429 mọi lần', 'Sau 3 lần thử lại, dòng sang pending với run_after ≥ 1 phút, error_class = rate_limit', 'Không quay vòng liên tục, không đánh dấu failed', 'HIGH'),
        c('[Hiệu năng] Gặp 429 thì phần còn lại của lô chạy tuần tự', 'Trong lô 12 đơn, đơn đầu nhận 429', 'Các đơn sau chạy từng cái một', 'Lô sau tự trở lại mức song song cũ', 'MEDIUM'),
      ],
    },
  },
  {
    title: 'Bỏ qua dữ liệu không đổi (hash), gửi lại tất cả, đổi workspace',
    nodes: [
      ['b1-hash', 'Bước 1: Đồng bộ lại khi dữ liệu không đổi', 'outbox.ts crmSyncJobHash + era_crm_sync_map.hash (migration 295)'],
      ['b2-force', 'Bước 2: Gửi lại tất cả (force)', 'resend/route.ts + crmSyncResendSchema.force + enqueueCrmSyncAll'],
      ['b3-workspace', 'Bước 3: Đổi địa chỉ hoặc tenant của đích Gem One', 'outbox.ts ensureDestinationFingerprint (địa chỉ + tenant, không tính khoá API)'],
      ['b4-old-tenant', 'Bước 4: Tenant chưa chạy schema-sync cột hash', 'readStoredHash / writeStoredHash bắt 42703'],
    ],
    cases: {
      'b1-hash': [
        c('[Luồng chính] Đồng bộ lại ngay sau lần đầu: gần như toàn "không đổi"', 'Đồng bộ 20 đơn, chờ xong, bấm Đồng bộ lần nữa', 'Dòng hàng chờ thành done rất nhanh', 'Không có request ghi nào tới Gem One cho đơn không đổi; log "[crm-sync] lô" có unchanged = 20', 'HIGH'),
        c('[Luồng chính] Sửa đơn rồi đồng bộ: chỉ đơn đã sửa được gửi', 'Đổi trạng thái thanh toán của 1 đơn, đồng bộ lại cả 20 đơn', 'Một đơn được PATCH, 19 đơn không đổi', 'Billing của đơn đó đúng trạng thái mới', 'HIGH'),
        c('[Biên] Đổi cách map phương thức thanh toán', 'Đổi Gắn phương thức thanh toán ↔ Gem One, đồng bộ lại', 'Đơn dùng phương thức đó được gửi lại', 'Hoá đơn nhận key mới; đơn khác không đổi', 'MEDIUM'),
        c('[Lỗi] Gửi lỗi thì chưa ghi dấu', 'Chặn mạng, đồng bộ 1 đơn (lỗi), bỏ chặn, đồng bộ lại', 'Lần sau vẫn gửi (không bị coi là không đổi)', 'Đơn lên Gem One', 'HIGH'),
        c('[Biên] Đơn thanh toán dở (tạo xong, đánh dấu đã thu lỗi)', 'Giả lập lỗi ở bước đánh dấu đã thu', 'Id hoá đơn được lưu, hash chưa ghi', 'Lần thử lại chỉ PATCH trạng thái, không tạo hoá đơn thứ hai', 'HIGH'),
        c('[Luồng chính] Khách, sản phẩm, danh mục, đơn vị cũng bỏ qua khi không đổi', 'Đồng bộ toàn bộ, rồi Đồng bộ lần hai', 'Các loại đều "không đổi"', 'Không request ghi nào ở lần hai', 'MEDIUM'),
        c('[Biên] Lệnh xoá không bị bỏ qua dù hash còn', 'Xoá một khách ở site đã đồng bộ', 'Lệnh delete vẫn gửi', 'Lead được xử lý đúng (xoá hoặc đánh dấu), liên kết bị xoá', 'MEDIUM'),
        c('[Bảo mật] Hash không chứa dữ liệu khách có thể đọc ngược', 'Đọc cột hash', 'Chuỗi md5 32 ký tự', 'Không có email, SĐT dạng rõ trong cột hash', 'LOW'),
      ],
      'b2-force': [
        c('[Luồng chính] API resend với force: true gửi lại cả đơn không đổi', 'POST /api/settings/crm-sync/resend {destinationId, scope:"orders", force:true} sau khi đã đồng bộ xong', 'Phản hồi data.queued > 0', 'Mọi đơn được gửi lại (log unchanged = 0)', 'HIGH'),
        c('[Rỗng] force không truyền', 'POST không có force', 'Hành vi mặc định', 'Bản ghi không đổi bị bỏ qua', 'MEDIUM'),
        c('[Biên] force sai kiểu', 'force: "yes"', 'HTTP 400 từ Zod', 'Không xếp việc nào', 'MEDIUM'),
        c('[Biên] force kèm khoảng ngày', 'force:true, dateFrom/dateTo', 'Chỉ bản ghi trong khoảng bị xoá dấu và gửi lại', 'Bản ghi ngoài khoảng không đổi', 'MEDIUM'),
      ],
      'b3-workspace': [
        c('[Luồng chính] Đổi tenant của đích sang workspace khác', 'Đổi x-tenant-id trong cấu hình đích, để job chạy một lượt', 'Log cảnh báo "Đích Gem One đổi workspace", liên kết id cũ bị xoá', 'Lần Đồng bộ sau tạo lại trong workspace mới, lead không trùng, không lỗi "not found"', 'HIGH'),
        c('[Biên] Đổi khoá API trong cùng workspace', 'Thay khoá API, giữ địa chỉ và tenant', 'Liên kết giữ nguyên', 'Không mất id, không tạo trùng', 'HIGH'),
        c('[Biên] Lần đầu có dấu vân tay (site cũ)', 'Site đã đồng bộ từ trước, chạy job lần đầu sau khi nâng cấp', 'Chỉ ghi nhận dấu, không xoá liên kết', 'Dữ liệu cũ nguyên vẹn', 'HIGH'),
        c('[Biên] Địa chỉ khác chữ hoa hoặc dấu / cuối', 'https://GEM.ai.vn/api/v1/ so với https://gem.ai.vn/api/v1', 'Coi là cùng workspace', 'Không xoá liên kết', 'LOW'),
      ],
      'b4-old-tenant': [
        c('[Biên] Tenant chưa có cột hash vẫn đồng bộ', 'Site chưa chạy schema-sync era_crm_sync_map', 'Đồng bộ chạy bình thường', 'Không lỗi 42703 ra ngoài; chỉ không có tính năng bỏ qua khi không đổi', 'HIGH'),
        c('[Luồng chính] Sau schema-sync có cột hash', 'Chạy schema-sync --table=era_crm_sync_map', 'Cột hash TEXT NOT NULL default rỗng', 'Lần đồng bộ sau ghi hash, lần kế bỏ qua đúng', 'HIGH'),
        c('[Biên] Migration 295 chạy lại', 'Chạy migration 295 hai lần', 'Lần hai không đổi gì', 'Blueprint chỉ có một cột hash', 'MEDIUM'),
      ],
    },
  },
  {
    title: 'Khoá chống tạo trùng lead, hoá đơn, item, deal',
    nodes: [
      ['c1-lead', 'Bước 1: Lead', 'lead.ts leadLockKeys + lock.ts withGemOneLocks: khoá theo workspace + email và SĐT'],
      ['c2-order', 'Bước 2: Hoá đơn của một đơn', 'adapters/gemone.ts syncOrder khoá order:<id>, lưu id trong khoá'],
      ['c3-item', 'Bước 3: Item, sản phẩm, danh mục, đơn vị', 'gemone.ts itemIdOf / syncProduct / syncCategory / syncUnit'],
      ['c4-erax', 'Bước 4: Deal và hoá đơn ErawebX, lead ERA', 'gemone/billing.ts khoá bill:<id> và bill-item:<tên>; lead-outbox qua syncGemOneLead'],
      ['c5-timeout', 'Bước 5: Chờ khoá quá hạn', 'lock.ts GEMONE_LOCK_WAIT_MS = 15 giây, GemOneLockTimeout'],
    ],
    cases: {
      'c1-lead': [
        c('[Luồng chính] Hai khách cùng email đặt hàng cùng lúc: một lead', 'Hai đơn khác tài khoản, cùng email, gửi cùng lúc', 'Hai hoá đơn', 'Một lead duy nhất trên Gem One', 'HIGH'),
        c('[Luồng chính] Cùng SĐT khác email: một lead', 'Hai đơn cùng SĐT khác email', 'Kết quả', 'Một lead (Gem One nhận trùng theo cả hai)', 'HIGH'),
        c('[Biên] Email khác hoa thường, SĐT có khoảng trắng', 'A@x.vn và a@X.vn; 090 123 4567 và 0901234567', 'Coi là cùng khoá', 'Không tạo hai lead', 'MEDIUM'),
        c('[Luồng chính] Đăng ký tài khoản ERA và đặt hàng site cùng một người cùng lúc', 'Đăng ký (lead ERA) và đồng bộ đơn khách trùng email', 'Hai luồng', 'Lead tạo một lần ở mỗi workspace tương ứng', 'MEDIUM'),
        c('[Biên] Không có email lẫn SĐT', 'Khách thiếu cả hai', 'Không lấy khoá', 'Đơn bị bỏ qua có lý do, không lỗi', 'MEDIUM'),
      ],
      'c2-order': [
        c('[Luồng chính] Đơn được sửa khi dòng cũ còn đang gửi: một hoá đơn', 'Xếp đơn, đổi trạng thái đơn ngay khi đang gửi', 'Hai dòng hàng chờ của cùng đơn', 'Một hoá đơn Gem One, dòng sau chỉ PATCH', 'HIGH'),
        c('[Luồng chính] "Gửi lại" ở trang cài đặt chạy cùng lúc với job nền', 'Bấm Gửi lại đúng lúc job chạy', 'Hai tiến trình cùng xử lý đơn', 'Không hoá đơn trùng', 'HIGH'),
        c('[Hiệu năng] Đơn khác nhau không chờ nhau', 'Hai đơn khác nhau cùng gửi', 'Chạy song song', 'Không bị tuần tự hoá vì khoá', 'MEDIUM'),
      ],
      'c3-item': [
        c('[Luồng chính] Hai đơn cùng mua sản phẩm chưa đồng bộ: một item', 'Sản phẩm mới chưa có id Gem One; hai đơn mua nó gửi cùng lúc', 'Item tạo từ dòng đơn', 'Chỉ một item trên Gem One, id lưu một lần', 'HIGH'),
        c('[Luồng chính] Sản phẩm sửa hai lần liên tiếp: một item', 'Sửa giá sản phẩm mới hai lần nhanh', 'Hai dòng chờ', 'Một item, lần hai PATCH', 'MEDIUM'),
        c('[Luồng chính] Đơn vị tính của sản phẩm tạo một lần', 'Hai sản phẩm cùng đơn vị mới', 'Đơn vị', 'Một đơn vị trên Gem One', 'MEDIUM'),
      ],
      'c4-erax': [
        c('[Luồng chính] Hoá đơn ErawebX: request tạo và job thử lại cùng chạy', 'Gọi syncGemOneBillingCreate hai lần cùng lúc cho một hoá đơn ERA', 'Kết quả', 'Một deal, một hoá đơn Gem One', 'HIGH'),
        c('[Luồng chính] Hai hoá đơn cùng gói: một item theo tên gói', 'Hai hoá đơn gia hạn gói chưa có item trên Gem One', 'Item tạo', 'Một item trên Gem One', 'MEDIUM'),
        c('[Lỗi] Chờ khoá quá hạn khi tạo hoá đơn ErawebX', 'Giữ khoá bill:<id> ở tiến trình khác > 15 giây', 'syncGemOneBillingCreate trả false', 'Có log cảnh báo, hoá đơn ERA vẫn tạo bình thường, thử lại sau', 'MEDIUM'),
      ],
      'c5-timeout': [
        c('[Lỗi] Chờ khoá quá hạn thì việc được xếp thử lại, không chạy không khoá', 'Giữ khoá của một khách ở kết nối khác > 15 giây', 'Việc gửi lead/đơn', 'Dòng sang pending (transient) hoặc lead trả lỗi tạm; không tạo lead trùng', 'HIGH'),
        c('[Lỗi] Không lấy được kết nối DB cho khoá', 'Hết pool admin', 'Có log "chỉ khoá trong tiến trình"', 'Đồng bộ vẫn chạy, không treo', 'MEDIUM'),
        c('[Bảo mật] Khoá nhả khi kết nối đứt', 'Cắt kết nối giữ khoá', 'Postgres nhả khoá phiên', 'Việc khác lấy được khoá, không kẹt vĩnh viễn', 'MEDIUM'),
      ],
    },
  },
  {
    title: 'Dữ liệu không đủ để gửi: trạng thái bỏ qua, hạn thanh toán, đo bước',
    nodes: [
      ['d1-skipped', 'Bước 1: Đơn không đủ dữ liệu', 'gemone.ts syncOrderUnlocked trả skipped; outbox.ts markSkipped → status discarded'],
      ['d2-due', 'Bước 2: Hạn thanh toán', 'gemone-payment.ts vnIso, dueDate dạng ISO 8601 +07:00 ở đơn site và hoá đơn ErawebX'],
      ['d3-trace', 'Bước 3: Đo thời gian từng bước', 'gemone.ts stepTimer, CRM_SYNC_TRACE=1, CRM_SYNC_SLOW_MS'],
    ],
    cases: {
      'd1-skipped': [
        c('[Rỗng] Đơn không có dòng hàng', 'Đồng bộ đơn không có sản phẩm', 'Dòng log', 'Trạng thái "Bỏ qua" kèm lý do "Đơn không có dòng hàng", không phải Lỗi, không tạo lead', 'HIGH'),
        c('[Rỗng] Đơn không có email và SĐT', 'Đồng bộ đơn khách vãng lai không có liên hệ', 'Dòng log', 'Bỏ qua kèm lý do, không tạo lead, không gọi Gem One', 'HIGH'),
        c('[Luồng chính] Bỏ qua không tự thử lại và không chặn lô', 'Lô có 1 đơn bỏ qua và 5 đơn tốt', '5 đơn done', 'Dòng bỏ qua là discarded, không lặp lại; số lỗi = 0', 'MEDIUM'),
        c('[Biên] Dọn nhật ký giữ discarded 365 ngày', 'Chạy cleanup', 'Dòng discarded mới còn nguyên', 'Chỉ dọn dòng quá hạn', 'LOW'),
      ],
      'd2-due': [
        c('[Luồng chính] Đơn chưa trả có hạn: dueDate kèm +07:00', 'Đơn chưa thanh toán có hạn thanh toán, đồng bộ', 'Body POST/PATCH hoá đơn', 'dueDate dạng 2026-12-21T01:30:00+07:00; trên Gem One hiện đúng giờ hạn (không lệch 7 giờ)', 'HIGH'),
        c('[Luồng chính] Hoá đơn ErawebX: dueDate kèm +07:00', 'Tạo hoá đơn gia hạn', 'Body POST /crm/invoices/', 'dueDate ISO +07:00 theo chính sách tự huỷ', 'HIGH'),
        c('[Biên] Đơn đã trả hoặc không có hạn không gửi dueDate', 'Đồng bộ đơn đã trả', 'Body PATCH', 'Không có trường dueDate', 'MEDIUM'),
        c('[Biên] Giờ 00:30 ngày mới giờ Việt Nam', 'Hạn 2026-12-20T17:30Z', 'dueDate', '2026-12-21T00:30:00+07:00, đúng ngày 21', 'MEDIUM'),
        c('[Lỗi] Gem One từ chối dueDate dạng ISO', 'Giả lập 400 với dueDate', 'Phản hồi', 'Báo lỗi validation rõ ràng; ghi nhận để chuyển lại dạng ngày nếu Gem One yêu cầu', 'MEDIUM'),
      ],
      'd3-trace': [
        c('[Luồng chính] CRM_SYNC_TRACE=1 ghi thời gian từng bước mỗi đơn', 'Bật env, đồng bộ 3 đơn mới', 'Log "[crm-sync] bước"', 'Mỗi đơn có stepsMs: lock, lead, items, invoice (và paid nếu đã trả), outcome ok', 'MEDIUM'),
        c('[Biên] Không bật trace: chỉ ghi khi chậm ≥ 3 giây', 'Đồng bộ đơn nhanh rồi đơn chậm (giả lập)', 'Log', 'Chỉ đơn chậm có dòng "bước"; CRM_SYNC_SLOW_MS đổi được ngưỡng', 'LOW'),
        c('[Lỗi] Lỗi giữa chừng vẫn ghi thời gian', 'Lead lỗi 500', 'Log', 'outcome là transient, stepsMs có bước lead', 'LOW'),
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

