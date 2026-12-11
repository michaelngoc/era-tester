/**
 * Seed kịch bản Tester Hub cho "Thanh toán nền tảng" của ErawebX billing (PR manage#2446, docs era-document-developer#738).
 * Chạy: `node scripts/seed_platform_payments.cjs` (cần `npm ci` trước; đọc tester/.env.local như inspect_db.cjs). `--dry` chỉ in số lượng.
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
  name: 'ErawebX billing: thanh toán nền tảng (chuyển khoản, PayOS, cần xem lại, huỷ duyệt)',
  file_patterns: [
    'src/lib/server/payments/platformSources.ts',
    'src/lib/server/payments/platformQrImage.ts',
    'src/lib/server/payments/manual.ts',
    'src/lib/server/billing/reviewQueue.ts',
    'src/lib/server/billing/revoke.ts',
    'src/lib/server/billing/unpaidReminder.ts',
    'src/lib/server/billing/expireUnpaid.ts',
    'src/lib/server/jobs/billingUnpaidExpireJob.ts',
    'src/components/Developer/PaymentSourceManager/**',
    'src/components/Developer/BillingManager/**',
    'src/components/Billing/**',
    'src/app/account/billing/**',
    'src/app/api/billing/**',
    'src/app/api/developer/payment-sources/**',
    'src/app/api/developer/billing/**',
  ],
};

// [tiêu đề, input, output, expected, priority]
const c = (title, input, output, expected, priority = 'MEDIUM') => ({ title, input, output, expected, priority });

const FLOWS = [
  {
    title: 'Thiết lập phương thức thanh toán nền tảng (/developer > Thanh toán nền tảng)',
    nodes: [
      ['a1-list', 'Bước 1: Danh sách hai phương thức', 'PaymentSourceManager: hai dòng cố định Chuyển khoản và PayOS, badge trạng thái (Chưa thiết lập / Thiếu thông tin / Đang tắt / Đang bật), logo, bấm dòng mới mở form'],
      ['a2-bank', 'Bước 2: Form chuyển khoản (ngân hàng, số tài khoản)', 'SourceForm manual: chọn ngân hàng theo BIN (VN_BANKS), số tài khoản, tên chủ tài khoản, nội dung'],
      ['a3-qr', 'Bước 3: Tải ảnh QR', 'POST /api/developer/payment-sources/qr-image, png/jpeg/webp tối đa 1 MB, kiểm byte đầu (platformQrImage.ts)'],
      ['a4-payos', 'Bước 4: Form PayOS', 'client id, api key, checksum key (protectConfig AES-256-GCM), công tắc bật'],
      ['a5-enable', 'Bước 5: Bật phương thức và một dòng mỗi loại', 'createPlatformSource trả 409 khi đã có dòng cùng loại; sửa dòng cũ'],
    ],
    cases: {
      'a1-list': [
        c('[Luồng chính] Mở tab Thanh toán nền tảng thấy đúng hai dòng', 'Đăng nhập admin, /developer, chọn Thanh toán nền tảng', 'Hai dòng Chuyển khoản và PayOS, mỗi dòng có logo và badge trạng thái, không có form mở sẵn, không có nút Thêm', 'Chỉ có hai dòng; bấm một dòng mới mở form của dòng đó, bấm lại thì đóng', 'HIGH'),
        c('[Rỗng] Chưa thiết lập gì', 'DB thử chưa có dòng nào trong era_platform_payment_source', 'Badge Chưa thiết lập ở cả hai dòng', 'Không lỗi, hai dòng vẫn mở được form', 'MEDIUM'),
        c('[Bảo mật] Vai developer chỉ ghi được khi chạy local', 'Production: tài khoản staff_role = developer thử lưu', 'API trả 403 "cần staff_role admin hoặc super_admin"', 'Chỉ admin và super_admin lưu được; GET vẫn xem được', 'HIGH'),
        c('[Responsive 375] Danh sách không tràn ngang', 'Viewport 375, mở tab', 'Dòng xếp dọc, chữ không vỡ khung, vùng bấm ≥ 44px', 'Không có thanh cuộn ngang', 'MEDIUM'),
        c('[Giao diện sáng/tối] Badge và chữ đọc được', 'Chuyển sáng/tối', 'Badge và mô tả đủ tương phản', 'Tương phản chữ ≥ 4.5:1 ở cả hai giao diện', 'LOW'),
      ],
      'a2-bank': [
        c('[Luồng chính] Lưu thông tin chuyển khoản hợp lệ', 'Chọn MB Bank, số tài khoản 0123456789, tên chủ tài khoản, bấm Lưu', 'Toast thành công, badge đổi sang Đang tắt hoặc Đang bật', 'Dòng được lưu; số tài khoản không hiện thô ở GET danh sách', 'HIGH'),
        c('[Rỗng] Bỏ trống số tài khoản', 'Để trống số tài khoản, bấm Lưu', 'Báo lỗi tại ô, không gọi API', 'Không lưu được, badge là Thiếu thông tin', 'HIGH'),
        c('[Rỗng] Chỉ khoảng trắng ở tên chủ tài khoản', 'Nhập "   ", bấm Lưu', 'Báo lỗi bắt buộc', 'Không lưu', 'MEDIUM'),
        c('[Biên] Số tài khoản quá dài và ký tự lạ', 'Nhập 40 chữ số, rồi chữ có dấu tiếng Việt', 'Báo lỗi định dạng theo schema Zod', 'Không lưu chuỗi sai định dạng', 'MEDIUM'),
        c('[Luồng chính] Logo ngân hàng đổi theo ngân hàng chọn', 'Chọn lần lượt MB, Vietcombank, ACB', 'Logo cạnh dòng đổi theo BIN', 'Logo hiện từ /payment/banks/<bin>.png; ngân hàng không có logo hiện icon chung', 'LOW'),
      ],
      'a3-qr': [
        c('[Luồng chính] Tải ảnh QR png hợp lệ', 'Chọn file png 200 KB, bấm tải', 'Xem trước ảnh, nút Bỏ ảnh QR', 'Lưu cùng form; khách thấy ảnh này ở khung chuyển khoản', 'HIGH'),
        c('[Biên] Ảnh vượt 1 MB', 'Chọn file 1,5 MB', 'Thông báo ảnh quá lớn', 'API từ chối, không lưu S3', 'MEDIUM'),
        c('[Bảo mật] File giả đuôi ảnh', 'Đổi tên file .exe hoặc .svg thành .png rồi tải', 'Thông báo định dạng không hợp lệ', 'Kiểm byte đầu từ chối; chỉ png, jpeg, webp', 'HIGH'),
        c('[Bảo mật] URL ảnh QR ngoài kho của nền tảng', 'Gọi PATCH với qrImageUrl trỏ domain khác', 'API trả lỗi 400', 'Chỉ chấp nhận URL do isPlatformQrUrl xác nhận', 'HIGH'),
        c('[Luồng chính] Bỏ ảnh QR', 'Bấm Bỏ ảnh QR rồi Lưu', 'Xem trước biến mất', 'Khách không còn thấy ảnh QR', 'LOW'),
      ],
      'a4-payos': [
        c('[Luồng chính] Lưu khoá PayOS', 'Nhập client id, api key, checksum key, Lưu', 'Toast thành công, badge Đang tắt', 'Khoá được mã hoá; GET không trả khoá thô', 'CRITICAL'),
        c('[Rỗng] Thiếu một trong ba khoá', 'Để trống checksum key, Lưu', 'Báo lỗi tại ô', 'Badge Thiếu thông tin; không bật được', 'HIGH'),
        c('[Bảo mật] Khoá không lộ ở phản hồi và log', 'Xem tab Network sau khi lưu', 'Phản hồi chỉ có dạng che (publicConfig)', 'Không có khoá thô trong JSON trả về', 'CRITICAL'),
      ],
      'a5-enable': [
        c('[Luồng chính] Bật rồi tắt phương thức', 'Bật công tắc Chuyển khoản, lưu; sau đó tắt', 'Badge Đang bật rồi Đang tắt', '/api/billing/payment-methods phản ánh đúng (chỉ trả phương thức đang bật và đủ thông tin)', 'HIGH'),
        c('[Lỗi] Tạo dòng thứ hai cùng loại', 'Gọi POST /api/developer/payment-sources với kind manual khi đã có', 'HTTP 409', 'Không tạo dòng mới', 'HIGH'),
        c('[Luồng chính] Bật cả hai thì khách thấy cả hai', 'Bật PayOS và Chuyển khoản, mở /account/billing', 'Bộ chọn phương thức có đủ hai phương thức', 'Dòng PayOS id nhỏ không che mất chuyển khoản', 'CRITICAL'),
      ],
    },
  },
  {
    title: 'Khách thanh toán hoá đơn (/account/billing)',
    nodes: [
      ['b1-history', 'Bước 1: Lịch sử hoá đơn', 'HistorySection: cột Mã, Nội dung, Ngày tạo, Hạn thanh toán (Còn N ngày), Phương thức, Tổng, Trạng thái, nút Thanh toán; dưới 1024px dạng thẻ'],
      ['b2-pick', 'Bước 2: Chọn phương thức', 'InvoicePayView + MethodLogo: chỉ hiện phương thức đang bật; logo PayOS và ngân hàng'],
      ['b3-payos', 'Bước 3: Thanh toán PayOS', 'PaymentFrame stage pending, QR, link, đếm ngược 15 phút; webhook /api/webhooks/payment/payos'],
      ['b4-transfer', 'Bước 4: Chuyển khoản và báo đã chuyển', 'PaymentFrame manual: ảnh QR tải lên, ngân hàng + logo, số tài khoản, số tiền, nội dung; nút Đã chuyển khoản gọi POST transfer-notice'],
      ['b5-renew', 'Bước 5: Màn Gia hạn', 'RenewSection: 3 ô CurrentPlan, InvoiceSummary, các bước ở trên cùng'],
    ],
    cases: {
      'b1-history': [
        c('[Luồng chính] Hoá đơn chờ có hạn và nút Thanh toán', 'Mở /account/billing tab Lịch sử với hoá đơn chưa trả tạo hôm nay', 'Cột Hạn thanh toán = ngày tạo + 7 ngày kèm "Còn 7 ngày"; nút Thanh toán', 'Hạn đúng theo billing.unpaid_cancel_days; hoá đơn đã trả không có nút', 'HIGH'),
        c('[Biên] Hạn còn dưới 1 ngày hoặc quá hạn', 'Hoá đơn tạo 6,5 ngày trước, và một hoá đơn quá hạn', 'Chữ đỏ: "Hết hạn hôm nay" hoặc "Quá hạn"', 'Nhãn và màu đúng, không âm số ngày', 'MEDIUM'),
        c('[Luồng chính] Cột Phương thức', 'Hoá đơn đã tạo giao dịch PayOS và một cái chuyển khoản', 'Cột hiện logo và tên phương thức đã chọn', 'Đúng phương thức tại thời điểm tạo', 'MEDIUM'),
        c('[Responsive 375] Thẻ hoá đơn', 'Viewport 375', 'Mỗi hoá đơn là một thẻ, có nhãn Phương thức và Hạn thanh toán, nút Thanh toán full width', 'Không tràn ngang, chạm ≥ 44px', 'HIGH'),
        c('[Responsive 768] Không dùng bảng chật', 'Viewport 768', 'Vẫn dạng thẻ (bảng chỉ từ 1024)', 'Cột không bị bóp chữ', 'MEDIUM'),
        c('[Bảo mật] Chỉ thấy hoá đơn của mình', 'Mở với tài khoản khác', 'Không thấy hoá đơn người khác', 'getInvoiceForAccess chặn không phải chủ', 'HIGH'),
      ],
      'b2-pick': [
        c('[Luồng chính] Bấm Thanh toán mở bộ chọn', 'Bấm Thanh toán ở hoá đơn chờ', 'Hai phương thức đang bật với logo; nút Quay lại', 'Chỉ hiện phương thức khả dụng; chọn xong tạo giao dịch mới cho cùng hoá đơn', 'HIGH'),
        c('[Rỗng] Không phương thức nào bật', 'Tắt cả hai ở /developer', 'Thông báo chưa có phương thức thanh toán', 'Không bấm thanh toán được; API trả PAYMENT_NOT_CONFIGURED 503', 'HIGH'),
        c('[Hiệu năng] Bấm liên tục', 'Bấm hai lần phương thức PayOS', 'Chỉ một giao dịch mở', 'Không tạo trùng link (rate limit 20 link / 10 phút)', 'MEDIUM'),
      ],
      'b3-payos': [
        c('[Luồng chính] Trả PayOS thành công', 'Chọn PayOS, trả bằng tài khoản thử của PayOS', 'Khung chuyển sang Đã thanh toán; hoá đơn đã trả; hạn website cộng thêm', 'Webhook ghi paid, website gia hạn đúng số tháng', 'CRITICAL'),
        c('[Lỗi] Link hết hạn', 'Đợi quá 15 phút không trả', 'Khung Hết hạn, nút tạo link mới', 'Tạo link mới cho cùng hoá đơn, không tạo hoá đơn mới', 'HIGH'),
        c('[Lỗi] Cổng báo đã trả nhưng hệ thống ghi lỗi', 'Giả lập onPaid lỗi (test DB thử)', 'Khách thấy "Đã nhận tiền, đang kiểm tra hoá đơn"', 'Giao dịch vào khung Cần xem lại ở /developer', 'CRITICAL'),
        c('[Bảo mật] Webhook sai chữ ký', 'POST /api/webhooks/payment/payos với chữ ký sai', 'HTTP 4xx, không đổi trạng thái', 'Hoá đơn vẫn chờ', 'CRITICAL'),
      ],
      'b4-transfer': [
        c('[Luồng chính] Khung chuyển khoản hiển thị đủ thông tin', 'Chọn Chuyển khoản', 'Ảnh QR đã tải lên, logo + tên ngân hàng, số tài khoản, số tiền, nội dung chuyển khoản, nút copy', 'Số tiền = tổng hoá đơn tính ở máy chủ; nội dung có mã hoá đơn', 'CRITICAL'),
        c('[Luồng chính] Bấm Đã chuyển khoản', 'Bấm nút Đã chuyển khoản', 'Thông báo "Đã báo cho kế toán..."', 'Giao dịch manual có raw_last.transfer_reported; dòng xuất hiện ở Cần xem lại', 'CRITICAL'),
        c('[Hiệu năng] Bấm nhiều lần', 'Bấm lại hoặc F5 rồi bấm', 'Không lỗi, không tạo thêm giao dịch', 'Lặp lại vô hại; quá 10 lần / 10 phút thì 429', 'MEDIUM'),
        c('[Lỗi] Hoá đơn đã huỷ hoặc đã trả', 'Gọi transfer-notice khi hoá đơn status 1 hoặc 2', 'HTTP 409 INVOICE_NOT_PAYABLE', 'Không ghi dấu', 'HIGH'),
        c('[Bảo mật] Người khác báo hộ', 'Tài khoản không phải chủ hoá đơn gọi transfer-notice', 'HTTP 403', 'Chỉ người tạo, chủ site hoặc super_admin', 'HIGH'),
        c('[Responsive 375] Khung chuyển khoản trên điện thoại', 'Viewport 375', 'Khung rộng tối đa 560px căn giữa, tên ngân hàng không gãy giữa từ, ảnh QR không tràn', 'Không tràn ngang', 'MEDIUM'),
        c('[A11y] Bàn phím', 'Tab tới nút Đã chuyển khoản, Enter', 'Focus rõ, kích hoạt được', 'Có role=status cho thông báo sau khi báo', 'LOW'),
      ],
      'b5-renew': [
        c('[Luồng chính] Màn Gia hạn gọn', 'Mở tab Gia hạn', 'Ba ô: gói + trạng thái, giá, hạn + "Còn lại N ngày"; Tóm tắt hoá đơn có dòng Hạn mới nổi bật', 'Không còn khối Gói hiện tại trùng lặp, chữ đậm nhạt rõ', 'MEDIUM'),
        c('[Giao diện sáng/tối] Tương phản chữ phụ', 'Chuyển sáng/tối', 'Chữ phụ zinc-600 / dark zinc-300', 'Tương phản ≥ 4.5:1', 'LOW'),
      ],
    },
  },
  {
    title: 'Admin xử lý giao dịch cần xem lại và huỷ duyệt (/developer > Hoá đơn)',
    nodes: [
      ['c1-panel', 'Bước 1: Khung Cần xem lại', 'ReviewQueue: gập được, số lượng, nhãn lý do, GET /api/developer/billing/review'],
      ['c2-confirm', 'Bước 2: Xác nhận đã nhận tiền chuyển khoản', 'POST /api/developer/billing/review/[ref]/confirm → confirmInvoiceTransfer'],
      ['c3-resolve', 'Bước 3: Đã xử lý ngoài', 'POST .../[ref]/resolve với ghi chú 3-500 ký tự → review_resolved'],
      ['c4-revoke', 'Bước 4: Huỷ duyệt hoá đơn đã trả', 'PATCH /api/developer/billing/[id] status 1 → 0: revokeInvoicePayment rút gia hạn website'],
      ['c5-email', 'Bước 5: Email báo nhân viên', 'sendReviewAlerts qua job billing-unpaid-expire; cấu hình billing.review_alert_emails'],
    ],
    cases: {
      'c1-panel': [
        c('[Luồng chính] Giao dịch lỗi hiện đúng lý do', 'Có giao dịch on_paid_failed, late_payment chưa áp dụng, needs_review', 'Mỗi dòng có hoá đơn, số tiền, cổng, nhãn lý do ngắn, email khách, giờ, mã giao dịch', 'Đúng sáu loại lý do theo raw_last; giao dịch sạch không vào', 'HIGH'),
        c('[Rỗng] Không có giao dịch cần xem', 'Xử lý hết', 'Một dòng "Không có giao dịch thanh toán nào cần xem lại"', 'Không hiện khung cảnh báo', 'MEDIUM'),
        c('[Luồng chính] Gập và mở khung', 'Bấm tiêu đề', 'Khung gập/mở, mũi tên xoay', 'aria-expanded đúng', 'LOW'),
        c('[Luồng chính] Bấm số hoá đơn mở chi tiết', 'Bấm "Hoá đơn #id"', 'Mở chi tiết hoá đơn', 'Đúng hoá đơn', 'MEDIUM'),
        c('[Responsive 375] Khung trên điện thoại', 'Viewport 375', 'Nút xuống dòng dưới thông tin, không tràn', 'Không tràn ngang, nút ≥ 40px', 'MEDIUM'),
        c('[Giao diện sáng/tối] Nhãn lý do', 'Chuyển sáng/tối', 'Nhãn vàng và xanh đọc rõ', 'Tương phản ≥ 4.5:1', 'LOW'),
      ],
      'c2-confirm': [
        c('[Luồng chính] Xác nhận chuyển khoản khách đã báo', 'Dòng "Khách báo đã chuyển khoản", bấm Xác nhận đã nhận tiền', 'Toast, dòng rời danh sách', 'Giao dịch paid, hoá đơn đã trả, website gia hạn, hoa hồng Affiliate ghi nếu có', 'CRITICAL'),
        c('[Hiệu năng] Bấm đúp', 'Bấm hai lần liên tiếp', 'Nút khoá "Đang xác nhận"', 'Không cộng hạn hai lần', 'HIGH'),
        c('[Lỗi] Hoá đơn đã huỷ', 'Huỷ hoá đơn rồi bấm xác nhận', 'Thông báo 409 hoá đơn đã huỷ, hoàn tiền ngoài hệ thống', 'Không đổi trạng thái', 'HIGH'),
        c('[Bảo mật] Vai không đủ quyền', 'Production: staff không phải admin gọi confirm', 'HTTP 403', 'Chỉ admin, super_admin', 'CRITICAL'),
      ],
      'c3-resolve': [
        c('[Luồng chính] Đánh dấu đã xử lý kèm ghi chú', 'Bấm Đã xử lý ngoài, nhập "đã gia hạn tay", gửi', 'Dòng rời danh sách', 'raw_last.review_resolved {by, at, note}; trạng thái hoá đơn không đổi', 'HIGH'),
        c('[Rỗng] Ghi chú rỗng hoặc dưới 3 ký tự', 'Gửi ghi chú "ab"', 'Báo lỗi tại ô', 'API 400, không ghi dấu', 'MEDIUM'),
        c('[Biên] Ghi chú 501 ký tự', 'Gửi quá 500', 'Báo lỗi', 'Không ghi', 'LOW'),
        c('[Bảo mật] Mã giao dịch lạ', 'ref có ký tự đặc biệt hoặc không thuộc hoá đơn nền tảng', 'HTTP 400 hoặc 404', 'Không ghi vào giao dịch ngoài erawebx', 'HIGH'),
      ],
      'c4-revoke': [
        c('[Luồng chính] Huỷ duyệt hoá đơn gia hạn', 'Mở hoá đơn đã trả, đổi Trạng thái sang Chờ thanh toán, Lưu', 'Cảnh báo vàng trước khi lưu; sau lưu hoá đơn là Chờ thanh toán', 'Hạn website về đúng ngày trước gia hạn; giao dịch status failed + revoked; hoa hồng Affiliate bị thu hồi', 'CRITICAL'),
        c('[Luồng chính] Duyệt lại sau khi huỷ duyệt', 'Xác nhận lại hoá đơn', 'Hoá đơn đã trả lại', 'Hạn website bằng hạn sau lần duyệt đầu (không cộng thừa)', 'HIGH'),
        c('[Biên] Có gia hạn chồng sau đó', 'Hoá đơn A duyệt, rồi hoá đơn B duyệt cho cùng site, huỷ duyệt A', 'Hạn giảm đúng số tháng của A', 'Hạn vẫn lớn hơn hạn gốc', 'HIGH'),
        c('[Luồng chính] Hoá đơn mua suất website', 'Huỷ duyệt hoá đơn erawebx_create', 'Hoá đơn về chờ', 'Suất tự mất (tính theo hoá đơn đã trả); không đụng hạn site nào', 'MEDIUM'),
        c('[Lỗi] Hoá đơn chưa trả', 'Gọi huỷ duyệt khi status 0', 'HTTP 409 chưa ở trạng thái đã trả', 'Không đổi', 'MEDIUM'),
        c('[Lỗi] Site hết hạn sau khi rút', 'Huỷ duyệt gia hạn làm hạn < hiện tại', 'Hạn đã lùi', 'Job hết hạn dùng thử khoá site như thường lệ; ghi chú hoá đơn nhắc hoàn tiền ngoài hệ thống', 'MEDIUM'),
      ],
      'c5-email': [
        c('[Luồng chính] Email gộp một lần', 'Đặt billing.review_alert_emails, tạo hai giao dịch cần xem, chờ job (hoặc chạy runBillingUnpaidExpire)', 'Một email liệt kê cả hai (hoá đơn, giao dịch, số tiền, khách, lý do), có link /developer', 'Mỗi giao dịch chỉ báo một lần (review_alert_sent_at)', 'HIGH'),
        c('[Rỗng] Chưa đặt người nhận', 'Để billing.review_alert_emails trống', 'Không gửi', 'Không đánh dấu đã báo; đặt email sau thì báo ở lượt kế', 'MEDIUM'),
        c('[Lỗi] Gửi mail lỗi', 'Giả lập eramail lỗi', 'Log cảnh báo', 'Lượt sau thử lại, không mất giao dịch', 'MEDIUM'),
        c('[Bảo mật] Nội dung email chống XSS', 'Email khách chứa ký tự HTML', 'Email hiển thị chuỗi thoát (escapeHtml)', 'Không chèn được HTML', 'MEDIUM'),
      ],
    },
  },
  {
    title: 'Job nhắc ngày 5 và tự huỷ hoá đơn chưa trả sau 7 ngày',
    nodes: [
      ['d1-remind', 'Bước 1: Email nhắc ngày thứ N-2', 'sendUnpaidInvoiceReminders: reminder_sent_at (migration 274), chỉ người tạo có email đã xác minh, bỏ hoá đơn đã có tiền'],
      ['d2-cancel', 'Bước 2: Tự huỷ sau N ngày', 'cancelStaleUnpaidInvoices: hỏi cổng trước khi huỷ; bỏ hoá đơn đã có tiền hoặc link đã trả; N = billing.unpaid_cancel_days'],
    ],
    cases: {
      'd1-remind': [
        c('[Luồng chính] Hoá đơn 5 ngày tuổi được nhắc một lần', 'Hoá đơn erawebx chờ trả tạo 5 ngày trước, người tạo email đã xác minh; chạy job hai lần', 'Một email: số hoá đơn, tổng tiền gồm VAT, hạn huỷ, link thanh toán', 'Lần hai không gửi nữa (reminder_sent_at)', 'HIGH'),
        c('[Biên] Chưa tới ngày 5 hoặc đã tới ngày 7', 'Hoá đơn 4 ngày tuổi; hoá đơn 8 ngày tuổi', 'Không nhắc', 'Chỉ nhắc trong khoảng [N-2, N)', 'MEDIUM'),
        c('[Bảo mật] Không nhắc hoá đơn đã có tiền hoặc email chưa xác minh', 'Hoá đơn có giao dịch trả muộn; người tạo email_verified = 0', 'Không email', 'Không doạ khách đã trả', 'HIGH'),
        c('[Lỗi] Gửi lỗi thì thử lại', 'Mail lỗi lần đầu', 'reminder_sent_at trả về NULL', 'Lượt sau gửi lại', 'MEDIUM'),
      ],
      'd2-cancel': [
        c('[Luồng chính] Tự huỷ sau 7 ngày', 'Hoá đơn chờ 8 ngày tuổi, không có tiền', 'Hoá đơn status 2', 'Link thanh toán đang mở được đóng, không còn thanh toán vào hoá đơn huỷ', 'HIGH'),
        c('[Biên] Đổi số ngày ở Cấu hình hệ thống', 'Đặt billing.unpaid_cancel_days = 3 hoặc 10', 'Hạn trên lịch sử hoá đơn và job đổi theo', 'Job dùng cùng giá trị với hạn hiển thị (unpaidPolicy.ts)', 'HIGH'),
        c('[Bảo mật] Không huỷ khi cổng báo đã trả hoặc đã có tiền', 'Hoá đơn có giao dịch paid hoặc late_payment; hoặc link PayOS đã trả ở cổng', 'Không huỷ', 'Hoá đơn giữ nguyên chờ xử lý, vào Cần xem lại nếu cần', 'CRITICAL'),
        c('[Hiệu năng] Hai tiến trình chạy trùng', 'Chạy job song song', 'Không huỷ hai lần, không gửi hai email', 'An toàn khi chạy trùng', 'MEDIUM'),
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
