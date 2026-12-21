/**
 * Seed kịch bản Tester Hub: ticket hỗ trợ, đợt thiết kế lại giao diện + thông báo cho site + khoá /ticket bằng mật khẩu
 * (manage PR #2514 sửa site_title, #2515 trang gặp lỗi + nút Hỗ trợ ở Visual Builder, #2522 thông báo/âm báo/khoá/giao diện theo mẫu).
 * Chạy: `node scripts/seed_ticket_reply_notify.cjs` (đọc era-tester/.env.local như inspect_db.cjs). `--dry` chỉ in kế hoạch, không ghi.
 * Một transaction: module + flow (tạo nếu chưa có) + case NEW (actual_result NULL, chèn bằng SQL để không gửi email báo lỗi).
 * Idempotent: chạy lại không chèn trùng (khoá node|tiêu đề); ca đã có mà nội dung đổi chỉ được sửa khi chưa ai chạy.
 * Không đụng module "Hỗ trợ (ticket): giao diện tối và giới hạn tệp đính kèm" (seed_ticket_dark_mode.cjs).
 */
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const DRY = process.argv.includes('--dry');
const PRIORITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];
const MANAGE_REPO = 'michaelngoc/eraweb4-manage';
const MODULE_NAME = 'Hỗ trợ (ticket): thông báo cho site, khoá /ticket, hộp thư mới, trang gặp lỗi (manage)';
const FLOW_TITLE = 'Ticket hỗ trợ: gửi yêu cầu, thông báo + âm báo cho site, mở khoá /ticket, hộp thư của staff';
// Đường dẫn tính từ gốc repo manage (như GitHub gửi). Chỉ các file riêng của đợt này, không phủ cả Ticket/** (module giao diện tối đã lo).
const FILE_PATTERNS = [
  'src/components/Ticket/TicketUnlock.tsx',
  'src/components/Ticket/TicketWorkspace.tsx',
  'src/components/Ticket/TicketInbox.tsx',
  'src/components/Ticket/ThreadView.tsx',
  'src/components/Ticket/SiteSupport.tsx',
  'src/components/Ticket/ticket-api.ts',
  'src/components/VisualBuilder/Toolbar/SupportButton.tsx',
  'src/lib/shared/support-from.ts',
  'src/lib/shared/notifications/sound.ts',
  'src/features/ticket/server/unlock.ts',
  'src/features/ticket/server/guard.ts',
  'src/features/ticket/server/runtime.ts',
  'src/app/api/ticket/unlock/**',
  'src/app/api/ticket/counts/**',
  'src/app/ticket/page.tsx',
  'src/app/(client)/support/page.tsx',
];

const NODES = [
  ['r1-form-page', 'Bước 1: Form gửi yêu cầu: ô "Trang gặp lỗi" và gửi kèm trình duyệt',
    'CreateForm (SiteSupport.tsx): ô "Trang gặp lỗi (địa chỉ trang bạn đang mở trước khi bấm Hỗ trợ, không bắt buộc)" maxLength 500, tự điền từ ?from=, sửa/xoá được; tick "Gửi kèm loại trình duyệt để đội hỗ trợ dễ tái hiện lỗi". buildContext: đường dẫn bắt đầu bằng "/" (không "//") được ghép window.location.origin; url cắt 500, userAgent cắt 300; không có gì thì không gửi context. Không còn ghi /support giả.'],
  ['r2-vb-button', 'Bước 2: Nút Hỗ trợ ở thanh công cụ Visual Builder và ?from=',
    'SupportButton (VisualBuilder/Toolbar/SupportButton.tsx): icon LifeBuoy, mở tab mới, href supportHrefFrom(pathname+search). sanitizeSupportFrom (lib/shared/support-from.ts): chỉ nhận đường dẫn nội bộ một dấu "/", loại /support và /support/*, bỏ tham số có token|secret|pass|code|key|auth|session|sig, dài > 500 thì bỏ. Trang /support (app/(client)/support/page.tsx) đưa ?from= đã lọc vào form.'],
  ['r3-site-thread', 'Bước 3: Cuộc trò chuyện ở /support: trạng thái tiếng Việt, giao diện mới',
    'SiteSupport.tsx Thread + ticket-api.ts: eventText đổi "Trạng thái: pending_site → closed" thành nhãn STATUS_LABEL (Đang mở, Chờ site, Tạm giữ, Đã xử lý, Đã đóng); STATUS_PILL nhãn màu; tab dạng viên "Đang xử lý"/"Đã xong"; dòng đang chọn có vạch xanh trái; nhãn "● Phản hồi mới" khi staff trả lời gần nhất và chưa đóng; bong bóng bo tròn; nút cao 44px (min-h-11).'],
  ['r4-site-notify', 'Bước 4: Chuông, toast và âm báo cho site khi staff phản hồi',
    'runtime.ts notifySiteOfTicket → notify(kind "ticket.reply", tiêu đề "Có phản hồi mới cho yêu cầu hỗ trợ <mã>" hoặc `Yêu cầu hỗ trợ <mã> đã chuyển sang "<trạng thái>"`, link /support?ticket=<mã>, dedupeKey ticket:<id>:<event>), người nhận = người tạo + người theo dõi phía site. NotificationBell: icon LifeBuoy, toast khi chuông đóng, playNotificationSound (lib/shared/notifications/sound.ts: hai nốt 880/1320 Hz, chống dồn 1,5 giây), nút loa Tắt/Bật âm báo lưu localStorage "era:notification-sound".'],
  ['r5-unlock', 'Bước 5: /ticket: màn nhập mật khẩu để mở khoá',
    'TicketUnlock.tsx: tiêu đề "Khu hỗ trợ Era", mô tả "Nhập mật khẩu tài khoản của bạn để vào. Phiên mở khoá kéo dài 8 giờ.", ô Mật khẩu (type=password, required, autoFocus), nút "Mở khu hỗ trợ" (đang chạy "Đang kiểm tra…"). POST /api/ticket/unlock (api/ticket/unlock/route.ts): so bcrypt với era_user_manager.password, giới hạn 5 lần/15 phút (checkPasswordReconfirmAttempt), cookie httpOnly era_ticket_unlock 8 giờ ký HMAC theo userId + sessionId (features/ticket/server/unlock.ts). guard.ts: API chưa mở khoá trả 403 TICKET_LOCKED.'],
  ['r6-lock-again', 'Bước 6: Chỉ báo mở khoá, nút "Khoá lại" và tự khoá khi hết hạn',
    'TicketWorkspace.tsx: "Đã mở khoá · còn X giờ Y phút" (ẩn dưới breakpoint sm), nút "Khoá lại" gọi DELETE /api/ticket/unlock (xoá cookie, maxAge 0) rồi router.refresh(); đồng hồ cập nhật mỗi phút; tới hạn tự router.refresh() về màn mật khẩu.'],
  ['r7-inbox', 'Bước 7: Hộp thư của staff: hàng đợi, số lượng, tìm kiếm',
    'TicketInbox.tsx: 5 hàng đợi Của tôi / Chưa giao / Sắp / đã quá hạn / Chờ site / Tất cả, mỗi hàng có số từ GET /api/ticket/counts (countTicketsForStaff: all, mine, unassigned, pending_site, overdue, theo visibilitySql). Dưới md: select thay cột hàng đợi. Ô "Tìm mã hoặc chủ đề…" trễ 250 ms; phân trang 30 dòng; tự tải lại 45 giây; nhãn "Cần trả lời", mức ưu tiên, SLA.'],
  ['r8-thread-staff', 'Bước 8: Khung hội thoại của staff và cột thông tin bên phải',
    'ThreadView.tsx: chọn Trạng thái / Ưu tiên / Người phụ trách / Gộp vào…, xác nhận gộp "Không hoàn tác được.", tab "Trả lời site" / "Ghi chú nội bộ" (vàng), Ctrl/⌘+Enter, mẫu trả lời, tệp đính kèm. Cột <aside> "THÔNG TIN" (chỉ từ lg): Site, Người gửi (creator_email từ era_user_manager), Trang gặp lỗi (liên kết chỉ khi http/https), Trình duyệt (browserLabel), Phản hồi đầu tiên.'],
  ['r9-cross', 'Bước 9: Toàn trang: responsive, bàn phím, sáng/tối, an toàn',
    '/support và /ticket: khổ 375/768/1280/1536, chạm ≥ 44 px, không tràn ngang; bàn phím Tab/Enter/Esc; giao diện sáng/tối; API support/ticket kiểm quyền ở server.'],
].map(([id, title, description], i) => ({ id, type: 'testStep', position: { x: 50 + i * 320, y: 140 }, data: { title, description } }));
const EDGES = NODES.slice(1).map((n, i) => ({ id: `e-${NODES[i].id}-${n.id}`, source: NODES[i].id, target: n.id }));

const TXT = 'chữ rõ, tương phản ≥ 4.5:1';

// [node, tiêu đề, input, output, expected, priority]
const CASES = [
  // r1: form trang gặp lỗi
  ['r1-form-page', '[Luồng chính] Mở /support?from=/vb/trang-chu: ô "Trang gặp lỗi" tự điền',
    'Đăng nhập manage, chọn website, mở /support?from=%2Fvisual%2F12%3Fpage%3D3, bấm "+ Gửi yêu cầu mới"',
    'Giao diện',
    'Ô "Trang gặp lỗi" đã có sẵn "/visual/12?page=3" (không phải "/support"); sửa được',
    'HIGH'],
  ['r1-form-page', '[Luồng chính] Gửi ticket: Hub staff thấy đúng địa chỉ trang gặp lỗi',
    'Từ /support?from=/products/abc, nhập chủ đề + mô tả hợp lệ, giữ nguyên ô "Trang gặp lỗi", bấm Gửi; sau đó staff mở ticket ở /ticket',
    'Toast "Đã gửi TK-xxxxxx"; ticket mở ra',
    'Cột thông tin "Trang gặp lỗi" ở /ticket là <origin manage>/products/abc (đường dẫn nội bộ được ghép origin), là liên kết mở tab mới (target=_blank, rel noopener noreferrer)',
    'CRITICAL'],
  ['r1-form-page', '[Luồng chính] Sửa địa chỉ trang trước khi gửi',
    'Mở form có sẵn ô "Trang gặp lỗi", xoá và dán https://shop.example.com/gio-hang, gửi',
    'Toast "Đã gửi"',
    'Ticket lưu context.url = https://shop.example.com/gio-hang (nguyên văn, không ghép origin); cột phải của staff hiển thị liên kết đúng địa chỉ đó',
    'HIGH'],
  ['r1-form-page', '[Rỗng] Xoá trống ô "Trang gặp lỗi" và bỏ tick trình duyệt',
    'Mở /support (không có ?from=), để trống ô trang gặp lỗi, bỏ tick "Gửi kèm loại trình duyệt…", gửi ticket hợp lệ',
    'Toast "Đã gửi"',
    'Gửi thành công, không có context; cột phải của staff: "Trang gặp lỗi: Không ghi", "Trình duyệt: Không ghi". Tuyệt đối không có địa chỉ /support giả',
    'HIGH'],
  ['r1-form-page', '[Luồng chính] Mở /support trực tiếp: ô trống, không điền sẵn /support',
    'Vào thẳng /support (gõ địa chỉ), bấm "+ Gửi yêu cầu mới"',
    'Giao diện',
    'Ô "Trang gặp lỗi" trống, placeholder "Dán địa chỉ trang bị lỗi nếu chưa có"; không có "/support" tự điền',
    'HIGH'],
  ['r1-form-page', '[Luồng chính] Tick gửi kèm trình duyệt',
    'Giữ tick "Gửi kèm loại trình duyệt…", gửi ticket; staff mở ticket',
    'Toast "Đã gửi"',
    'Cột phải staff "Trình duyệt" dạng rút gọn, ví dụ "Chrome 131 · macOS" (đúng trình duyệt đang dùng)',
    'MEDIUM'],
  ['r1-form-page', '[Biên] Ô "Trang gặp lỗi" tối đa 500 ký tự',
    'Dán chuỗi 600 ký tự vào ô "Trang gặp lỗi"',
    'Giao diện',
    'Ô chỉ nhận tối đa 500 ký tự (maxLength 500); gửi được; context.url không vượt 500',
    'LOW'],
  ['r1-form-page', '[Bảo mật/XSS] Địa chỉ dạng javascript: không thành liên kết bấm được',
    'Ở ô "Trang gặp lỗi" nhập javascript:alert(1), gửi; staff mở ticket ở /ticket',
    'Giao diện staff',
    'Cột phải hiển thị chữ "javascript:alert(1)" như văn bản thường (không phải thẻ <a>); bấm vào không chạy mã',
    'CRITICAL'],
  ['r1-form-page', '[Bảo mật/XSS] Địa chỉ chứa <script> hiển thị như văn bản',
    'Ô "Trang gặp lỗi" nhập <img src=x onerror=alert(1)>, gửi; staff mở ticket',
    'Giao diện staff',
    'Hiển thị nguyên chuỗi, không thực thi, không vỡ khung (break-all)',
    'HIGH'],
  ['r1-form-page', '[Rỗng] Gửi form thiếu chủ đề hoặc mô tả',
    'Để trống Chủ đề hoặc mô tả, bấm Gửi',
    'Giao diện',
    'Trình duyệt chặn gửi (required), nhắc điền; không gọi API, không tạo ticket',
    'MEDIUM'],

  // r2: nút Visual Builder, ?from=
  ['r2-vb-button', '[Luồng chính] Nút Hỗ trợ ở Visual Builder mở tab mới kèm trang đang dựng',
    'Mở Visual Builder của một trang (đường dẫn dạng /visual/..), bấm icon phao cứu sinh ở thanh công cụ',
    'Tab mới',
    'Mở tab mới /support?from=<đường dẫn builder đang mở> (đã mã hoá); tab builder không đổi, bản đang dựng không mất; tooltip "Gửi yêu cầu hỗ trợ (mở tab mới)"',
    'HIGH'],
  ['r2-vb-button', '[Bảo mật] Tham số nhạy cảm bị bỏ khỏi địa chỉ gửi kèm',
    'Mở /support?from=%2Fvisual%2F1%3Ftoken%3Dabc%26code%3D9%26tab%3Dstyle',
    'Giao diện',
    'Ô "Trang gặp lỗi" còn "/visual/1?tab=style"; token và code bị loại',
    'CRITICAL'],
  ['r2-vb-button', '[Bảo mật] ?from= trỏ ra ngoài bị bỏ (open redirect / URL tuyệt đối)',
    'Mở lần lượt /support?from=https%3A%2F%2Fevil.com, ?from=%2F%2Fevil.com, ?from=%2F%5Cevil.com, ?from=javascript%3Aalert(1)',
    'Giao diện',
    'Cả bốn: ô "Trang gặp lỗi" để trống (sanitizeSupportFrom trả null), không điều hướng đi đâu',
    'CRITICAL'],
  ['r2-vb-button', '[Biên] ?from= trỏ về chính /support hoặc quá dài',
    'Mở /support?from=%2Fsupport%3Fticket%3DTK-000001, rồi ?from= một đường dẫn dài hơn 500 ký tự',
    'Giao diện',
    'Cả hai: ô "Trang gặp lỗi" để trống (không ghi trang hỗ trợ, không ghi chuỗi quá dài)',
    'MEDIUM'],
  ['r2-vb-button', '[Responsive 375] Nút Hỗ trợ trên thanh công cụ builder khổ hẹp',
    'Mở Visual Builder ở khổ 375 px',
    'Giao diện',
    'Nút Hỗ trợ chạm được ≥ 44 × 44 px (max-md:min-h-11 min-w-11), không bị che hoặc tràn thanh công cụ',
    'MEDIUM'],
  ['r2-vb-button', '[A11y] Nút Hỗ trợ có nhãn và tooltip',
    'Tab tới nút Hỗ trợ ở builder bằng bàn phím, Enter',
    'Giao diện',
    'Nút có aria-label "Gửi yêu cầu hỗ trợ (mở tab mới)", focus nhìn thấy; Enter mở tab mới; icon aria-hidden',
    'LOW'],

  // r3: thread site
  ['r3-site-thread', '[Luồng chính] Dòng đổi trạng thái hiện tiếng Việt, không lộ biến',
    'Staff đổi một ticket từ "Chờ site" sang "Đã đóng"; site mở ticket đó ở /support',
    'Giao diện',
    'Dòng sự kiện: "Trạng thái: Chờ site → Đã đóng"; không có chuỗi "pending_site", "closed" hay mũi tên giữa hai mã thô',
    'CRITICAL'],
  ['r3-site-thread', '[Luồng chính] Dòng trạng thái đã lưu từ trước cũng được đổi nhãn',
    'Mở ticket cũ có dòng sự kiện lưu nguyên văn "Trạng thái: open → pending_site"',
    'Giao diện',
    'Hiển thị "Trạng thái: Đang mở → Chờ site" (đổi lúc hiển thị, không cần dữ liệu mới)',
    'HIGH'],
  ['r3-site-thread', '[Giao diện] Nhãn trạng thái có màu và đọc rõ ở sáng/tối',
    'Có ticket ở đủ 5 trạng thái; xem danh sách ở giao diện sáng rồi tối',
    'Giao diện',
    `Đang mở xanh dương, Chờ site vàng, Tạm giữ xám, Đã xử lý xanh lá, Đã đóng xám nhạt; ${TXT} ở cả hai giao diện`,
    'MEDIUM'],
  ['r3-site-thread', '[Luồng chính] Nhãn "● Phản hồi mới" đúng điều kiện',
    'Ticket A: tin cuối công khai là của staff, chưa đóng. Ticket B: tin cuối của site. Ticket C: tin cuối của staff nhưng đã đóng',
    'Danh sách /support',
    'Chỉ ticket A có nhãn "● Phản hồi mới" (xanh lá); B và C không có',
    'MEDIUM'],
  ['r3-site-thread', '[Giao diện] Dòng đang chọn có vạch xanh bên trái, hover đổi nền',
    'Bấm một ticket trong danh sách, rê chuột lên dòng khác',
    'Giao diện',
    'Dòng đang chọn có vạch xanh trái (border-l-blue-600) và nền xanh nhạt; dòng hover đổi nền; tab "Đang xử lý"/"Đã xong" dạng viên, tab chọn nền đậm',
    'LOW'],
  ['r3-site-thread', '[Luồng chính] Đóng yêu cầu, mở lại, đánh giá',
    'Bấm "Đóng yêu cầu"; sau đó "Mở lại"; ở ticket đã xử lý bấm 4 sao rồi "Gửi đánh giá"',
    'Giao diện',
    'Trạng thái đổi theo, sinh dòng sự kiện tiếng Việt; thanh đánh giá chỉ hiện khi Đã xử lý/Đã đóng và chưa chấm; sau khi gửi thanh biến mất',
    'MEDIUM'],
  ['r3-site-thread', '[Responsive 375] /support trên điện thoại',
    'Mở /support ở 375 px, vào một ticket, gõ trả lời',
    'Giao diện',
    'Không tràn ngang; nút "Gửi yêu cầu mới", "Đóng yêu cầu", "Gửi" cao ≥ 44 px; bong bóng chat không vỡ khung với chuỗi dài không dấu cách',
    'HIGH'],

  // r4: thông báo
  ['r4-site-notify', '[Luồng chính] Staff trả lời công khai: người gửi site nhận chuông',
    'Site A gửi ticket (người tạo đang mở dashboard ở trang khác). Staff trả lời công khai ở /ticket',
    'Chuông ở header dashboard của site A',
    'Số chưa đọc tăng 1 ngay (realtime, không cần tải lại); mở chuông thấy "Có phản hồi mới cho yêu cầu hỗ trợ TK-xxxxxx", dòng mô tả là đoạn đầu nội dung trả lời (≤ 300 ký tự), icon phao cứu sinh',
    'CRITICAL'],
  ['r4-site-notify', '[Luồng chính] Toast hiện khi chuông đang đóng',
    'Người tạo ticket đang ở một trang dashboard bất kỳ, chuông đóng; staff trả lời',
    'Toast',
    'Hiện toast với tiêu đề thông báo và phần mô tả; chuông đang mở thì không toast mà danh sách tự làm mới',
    'HIGH'],
  ['r4-site-notify', '[Luồng chính] Bấm thông báo mở đúng ticket',
    'Bấm thông báo "Có phản hồi mới…" trong chuông',
    'Điều hướng',
    'Chuyển tới /support?ticket=TK-xxxxxx, ticket đó mở sẵn trong khung phải; thông báo chuyển sang đã đọc',
    'HIGH'],
  ['r4-site-notify', '[Luồng chính] Staff đổi trạng thái cũng báo cho site',
    'Staff đổi ticket sang "Đã xử lý" (hoặc Đã đóng)',
    'Chuông của site',
    'Có thông báo "Yêu cầu hỗ trợ TK-xxxxxx đã chuyển sang …", nội dung là chủ đề ticket, link /support?ticket=…',
    'HIGH'],
  ['r4-site-notify', '[Lỗi] Thông báo đổi trạng thái hiện nhãn tiếng Việt, không lộ mã',
    'Staff đổi ticket sang "Đã đóng" hoặc "Chờ site"; xem tiêu đề thông báo ở chuông của site',
    'Chuông của site',
    'Tiêu đề dùng nhãn tiếng Việt (ví dụ đã chuyển sang "Đã đóng"), không lộ mã thô như "closed"/"pending_site". Áp dụng cả tiêu đề email gửi site ([TK-…] Yêu cầu hỗ trợ đã chuyển sang "<nhãn>"). Đã sửa ở nhánh fix/ticket-notify-status-label',
    'HIGH'],
  ['r4-site-notify', '[Luồng chính] Nhiều phản hồi liên tiếp gộp vào một thông báo',
    'Staff trả lời ticket 3 lần liên tiếp; người dùng chưa đọc',
    'Chuông của site',
    'Chỉ có một dòng cho ticket đó (dedupeKey ticket:<id>:message.staff), nội dung là phản hồi mới nhất, số chưa đọc không tăng thêm sai, dòng lên đầu danh sách và hiện lại là chưa đọc nếu từng đã đọc',
    'MEDIUM'],
  ['r4-site-notify', '[Bảo mật] Người không thuộc site không nhận thông báo',
    'Tài khoản B không phải thành viên website của ticket; staff trả lời ticket đó',
    'Chuông của B',
    'B không nhận thông báo; chỉ người tạo và người theo dõi phía site (là thành viên site) nhận',
    'CRITICAL'],
  ['r4-site-notify', '[Luồng chính] Ghi chú nội bộ không tạo thông báo cho site',
    'Staff lưu "Ghi chú nội bộ" ở ticket',
    'Chuông của site',
    'Site không nhận thông báo nào và không thấy ghi chú',
    'CRITICAL'],
  ['r4-site-notify', '[Luồng chính] Âm báo kêu khi có thông báo mới',
    'Người dùng đã tương tác với trang (bấm gì đó), âm báo đang bật; staff trả lời',
    'Âm thanh',
    'Phát hai nốt ngắn (cao dần); nhiều thông báo dồn trong 1,5 giây chỉ kêu một lần',
    'HIGH'],
  ['r4-site-notify', '[Luồng chính] Tắt/bật âm báo bằng nút loa và nhớ lựa chọn',
    'Mở chuông, bấm nút loa (đổi sang "Bật âm báo", icon loa gạch), tải lại trang, staff trả lời',
    'Âm thanh + giao diện',
    'Không còn tiếng; sau khi tải lại nút vẫn ở trạng thái tắt (localStorage era:notification-sound = off); bấm lại thì bật và có tiếng; nút có aria-pressed và aria-label Tắt/Bật âm báo',
    'MEDIUM'],
  ['r4-site-notify', '[Lỗi] Trình duyệt chặn âm thanh: im lặng, không báo lỗi',
    'Mở trang rồi không bấm gì, để staff trả lời ngay',
    'Console + giao diện',
    'Không có tiếng, không toast lỗi, không lỗi đỏ trong console; chuông và toast vẫn hoạt động',
    'LOW'],
  ['r4-site-notify', '[Giao diện sáng/tối] Dòng thông báo ticket đọc rõ',
    'Xem chuông có thông báo ticket ở giao diện sáng và tối',
    'Giao diện',
    `Icon phao cứu sinh, tiêu đề, mô tả đọc rõ; ${TXT}`,
    'LOW'],

  // r5: mở khoá
  ['r5-unlock', '[Luồng chính] Staff đã đăng nhập vẫn phải nhập mật khẩu mới vào /ticket',
    'Đăng nhập bằng tài khoản staff_role support/admin, mở /ticket lần đầu (chưa có cookie mở khoá)',
    'Giao diện',
    'Hiện màn "Khu hỗ trợ Era" với ô Mật khẩu (che ký tự, tự focus), nút "Mở khu hỗ trợ"; KHÔNG thấy hộp thư',
    'CRITICAL'],
  ['r5-unlock', '[Luồng chính] Nhập đúng mật khẩu thì vào được',
    'Nhập mật khẩu đúng của chính tài khoản, bấm "Mở khu hỗ trợ" (người kiểm thử tự gõ mật khẩu)',
    'Giao diện',
    'Nút đổi thành "Đang kiểm tra…" rồi trang tải lại, hiện hộp thư; cookie era_ticket_unlock (httpOnly, 8 giờ) được đặt; header có "Đã mở khoá · còn 7 giờ 59 phút" (hoặc 8 giờ 0 phút)',
    'CRITICAL'],
  ['r5-unlock', '[Lỗi] Sai mật khẩu',
    'Nhập mật khẩu sai, bấm mở',
    'Giao diện',
    'Dòng đỏ (role=alert) "Mật khẩu không đúng"; vẫn ở màn khoá; không đặt cookie',
    'HIGH'],
  ['r5-unlock', '[Rỗng] Để trống mật khẩu',
    'Bấm "Mở khu hỗ trợ" khi ô trống',
    'Giao diện',
    'Trình duyệt chặn (required); gọi thẳng API với password rỗng trả 400 "Nhập mật khẩu tài khoản của bạn"',
    'MEDIUM'],
  ['r5-unlock', '[Biên] Mật khẩu dài hơn 200 ký tự',
    'Gọi POST /api/ticket/unlock với password 201 ký tự',
    'API',
    '400 "Nhập mật khẩu tài khoản của bạn", không so mật khẩu, không đặt cookie',
    'LOW'],
  ['r5-unlock', '[Bảo mật] Giới hạn thử sai: 5 lần trong 15 phút',
    'Nhập sai mật khẩu liên tiếp 6 lần',
    'Giao diện + API',
    'Từ lần vượt giới hạn: 429 với thông báo thử quá nhiều lần (tooManyAttemptsResponse), kể cả sau đó nhập đúng cũng bị chặn tới hết thời gian khoá',
    'CRITICAL'],
  ['r5-unlock', '[Bảo mật] Gọi thẳng API khi chưa mở khoá bị chặn',
    'Đã đăng nhập staff nhưng chưa mở khoá: gọi GET /api/ticket/tickets, /api/ticket/counts, /api/ticket/me',
    'API',
    'Cả ba trả 403 với mã TICKET_LOCKED và câu "Khu hỗ trợ đang khoá: nhập lại mật khẩu để mở"',
    'CRITICAL'],
  ['r5-unlock', '[Bảo mật] Cookie của người khác hoặc bị sửa không dùng được',
    'Sao chép cookie era_ticket_unlock của staff A sang phiên của staff B; sửa một ký tự của chữ ký; sửa userId trong cookie',
    'API + giao diện',
    'Cả ba trường hợp: vẫn bị khoá (màn mật khẩu / 403 TICKET_LOCKED)',
    'CRITICAL'],
  ['r5-unlock', '[Bảo mật] Đăng xuất hoặc đăng nhập phiên mới thì khoá lại',
    'Mở khoá, đăng xuất, đăng nhập lại cùng tài khoản, vào /ticket',
    'Giao diện',
    'Hiện lại màn mật khẩu (cookie gắn với phiên đăng nhập cũ)',
    'HIGH'],
  ['r5-unlock', '[Bảo mật] Người không phải staff không vào được',
    'Tài khoản thường (không có staff_role phù hợp) mở /ticket; gọi POST /api/ticket/unlock',
    'Giao diện + API',
    'Trang "Chưa có quyền vào khu hỗ trợ"; API 403 "Cần staff_role support, developer, cto, admin hoặc super_admin"; chưa đăng nhập thì /ticket chuyển tới /login và API 401',
    'CRITICAL'],
  ['r5-unlock', '[Lỗi] Tài khoản chưa đặt mật khẩu (đăng nhập bằng Google/OTP)',
    'Staff chưa có mật khẩu mở /ticket, nhập bất kỳ',
    'Giao diện',
    '400 "Tài khoản chưa đặt mật khẩu nên chưa thể mở khu hỗ trợ. Hãy đặt mật khẩu trong phần Tài khoản." hiện ở dòng đỏ; không mở được',
    'MEDIUM'],
  ['r5-unlock', '[Responsive 375] Màn mật khẩu trên điện thoại',
    'Mở /ticket chưa mở khoá ở 375 px, giao diện sáng và tối',
    'Giao diện',
    `Thẻ căn giữa không tràn ngang, ô và nút chạm được, ${TXT}; bàn phím ảo không che nút`,
    'MEDIUM'],
  ['r5-unlock', '[A11y] Màn mật khẩu dùng bàn phím và trình đọc màn hình',
    'Chỉ dùng Tab/Enter: nhập mật khẩu, Enter để gửi',
    'Giao diện',
    'Ô có label "Mật khẩu" (htmlFor), autoComplete current-password cho trình quản lý mật khẩu, Enter gửi form, lỗi đọc được nhờ role=alert',
    'LOW'],

  // r6: khoá lại
  ['r6-lock-again', '[Luồng chính] Chỉ báo thời gian còn lại',
    'Mở khoá xong, đợi 2 phút ở /ticket',
    'Giao diện',
    'Header "Đã mở khoá · còn X giờ Y phút" giảm đúng theo phút thực (cập nhật mỗi phút); biểu tượng ổ khoá mở',
    'MEDIUM'],
  ['r6-lock-again', '[Luồng chính] Bấm "Khoá lại"',
    'Bấm nút "Khoá lại" ở header',
    'Giao diện + API',
    'DELETE /api/ticket/unlock xoá cookie; trang tải lại về màn mật khẩu; gọi API ticket ngay sau đó trả 403 TICKET_LOCKED; nhập lại mật khẩu thì vào được',
    'HIGH'],
  ['r6-lock-again', '[Luồng chính] Hết 8 giờ tự khoá',
    'Mở khoá, chỉnh đồng hồ máy/cookie để quá hạn (hoặc đợi hết 8 giờ), để trang mở',
    'Giao diện',
    'Tới hạn trang tự tải lại về màn mật khẩu; thao tác API tiếp theo trả 403 TICKET_LOCKED',
    'MEDIUM'],
  ['r6-lock-again', '[Responsive 375] Header khoá trên điện thoại',
    'Mở /ticket đã mở khoá ở 375 px',
    'Giao diện',
    'Chữ "Đã mở khoá · còn…" ẩn (dưới sm), nút "Khoá lại" vẫn thấy và chạm được ≥ 36 px, không tràn ngang cùng chuông',
    'LOW'],

  // r7: inbox
  ['r7-inbox', '[Luồng chính] Số lượng ở từng hàng đợi',
    'Dữ liệu: 2 ticket giao cho tôi, 3 chưa giao, 1 chờ site, 1 quá hạn SLA. Mở /ticket',
    'Giao diện',
    'Cạnh mỗi hàng đợi hiện số đúng (Của tôi 2, Chưa giao 3, Chờ site 1, Sắp / đã quá hạn 1, Tất cả = số ticket tôi nhìn thấy); số khớp với số dòng trong danh sách khi bấm vào',
    'HIGH'],
  ['r7-inbox', '[Luồng chính] Số lượng cập nhật khi có ticket mới hoặc đổi trạng thái',
    'Giữ /ticket mở; site gửi ticket mới; staff khác nhận một ticket',
    'Giao diện',
    'Trong ≤ 45 giây (hoặc ngay khi có sự kiện realtime) các số đổi theo, không cần tải lại',
    'MEDIUM'],
  ['r7-inbox', '[Bảo mật] Số lượng và danh sách chỉ gồm site mình được phụ trách',
    'Staff chỉ phụ trách site A xem hàng đợi "Tất cả"',
    'Giao diện + API',
    'Số "Tất cả" = ticket của site A + ticket chưa giao của site khác (đúng visibilitySql), không có ticket đã giao riêng cho người khác ở site khác; GET /api/ticket/counts cho cùng kết quả',
    'CRITICAL'],
  ['r7-inbox', '[Rỗng] Hàng đợi trống',
    'Chọn hàng đợi không có ticket',
    'Giao diện',
    'Dòng "Không có ticket nào."; số bên cạnh là 0 (hiện 0, không để trống)',
    'LOW'],
  ['r7-inbox', '[Luồng chính] Tìm theo mã hoặc chủ đề',
    'Gõ "TK-000012" rồi gõ một từ trong chủ đề vào "Tìm mã hoặc chủ đề…"',
    'Giao diện',
    'Danh sách lọc sau ~250 ms, về trang 1; xoá ô thì trở lại đủ; không gọi API mỗi phím gõ',
    'MEDIUM'],
  ['r7-inbox', '[Biên] Phân trang 30 dòng',
    'Có > 30 ticket ở "Tất cả"',
    'Giao diện',
    'Hiện thanh "1–30 / N" với nút Trước/Sau; Trước tắt ở trang 1, Sau tắt ở trang cuối',
    'LOW'],
  ['r7-inbox', '[Responsive 375] Hàng đợi chuyển thành ô chọn trên điện thoại',
    'Mở /ticket ở 375 px',
    'Giao diện',
    'Cột hàng đợi ẩn, thay bằng select; chọn ticket thì chỉ hiện khung hội thoại với nút "← Danh sách"; không tràn ngang',
    'HIGH'],
  ['r7-inbox', '[Giao diện sáng/tối] Hộp thư đọc rõ',
    'Xem hộp thư ở giao diện sáng và tối',
    'Giao diện',
    `Hàng đợi đang chọn nền xanh nhạt, dòng đang chọn có vạch xanh trái, nhãn trạng thái màu, SLA, "Cần trả lời"; ${TXT}`,
    'MEDIUM'],

  // r8: thread staff + cột phải
  ['r8-thread-staff', '[Luồng chính] Cột thông tin bên phải ở màn rộng',
    'Mở một ticket ở /ticket với màn ≥ 1024 px',
    'Giao diện',
    'Cột "THÔNG TIN" rộng 256 px hiện Site (tên website), Người gửi (email người tạo), Trang gặp lỗi, Trình duyệt, Phản hồi đầu tiên',
    'HIGH'],
  ['r8-thread-staff', '[Luồng chính] Cột phải ẩn ở màn dưới 1024 px',
    'Thu hẹp cửa sổ dưới 1024 px',
    'Giao diện',
    'Cột thông tin ẩn, khung hội thoại chiếm hết chỗ, không tràn ngang',
    'MEDIUM'],
  ['r8-thread-staff', '[Rỗng] Ticket cũ không có context hoặc người tạo đã bị xoá',
    'Mở ticket tạo trước bản này (context NULL) và ticket có người tạo không còn',
    'Giao diện',
    'Trang gặp lỗi "Không ghi", Trình duyệt "Không ghi", Người gửi "Không rõ"; không lỗi trang',
    'HIGH'],
  ['r8-thread-staff', '[Luồng chính] "Phản hồi đầu tiên" theo trạng thái',
    'Mở ticket chưa ai trả lời, rồi trả lời công khai một lần',
    'Giao diện',
    'Trước: hiện thời hạn SLA (Còn/Quá …) hoặc "Chưa phản hồi"; sau: "Đã phản hồi X phút trước"',
    'MEDIUM'],
  ['r8-thread-staff', '[Luồng chính] Rút gọn trình duyệt',
    'Ticket có userAgent Chrome/macOS, Edge/Windows, Firefox/Linux, Safari/iOS, Chrome/Android',
    'Giao diện',
    'Lần lượt "Chrome N · macOS", "Edge N · Windows", "Firefox N · Linux", "Safari N · iOS", "Chrome N · Android"; UA lạ hiện tối đa 60 ký tự đầu',
    'LOW'],
  ['r8-thread-staff', '[Luồng chính] Staff đổi trạng thái: site thấy dòng tiếng Việt',
    'Ở /ticket đổi ticket từ "Đang mở" sang "Chờ site"',
    'Giao diện cả hai phía',
    'Staff và site đều thấy "Trạng thái: Đang mở → Chờ site" (nhãn tiếng Việt); danh sách và số hàng đợi cập nhật',
    'HIGH'],
  ['r8-thread-staff', '[Luồng chính] Trả lời công khai và ghi chú nội bộ',
    'Gõ nội dung, Ctrl/⌘ + Enter ở tab "Trả lời site"; chuyển tab "Ghi chú nội bộ" và lưu',
    'Giao diện',
    'Tin công khai bong bóng xanh bên phải; ghi chú nội bộ khung vàng có nhãn "Ghi chú nội bộ"; site chỉ thấy tin công khai',
    'HIGH'],
  ['r8-thread-staff', '[Luồng chính] Ticket đã đóng khoá ô trả lời công khai',
    'Mở ticket "Đã đóng"',
    'Giao diện',
    'Ô trả lời công khai bị khoá với placeholder "Ticket đã đóng. Đổi trạng thái để trả lời."; ghi chú nội bộ vẫn lưu được',
    'MEDIUM'],
  ['r8-thread-staff', '[Luồng chính] Gộp ticket có bước xác nhận',
    'Ở ticket có ticket khác cùng site, chọn "Gộp vào…"',
    'Giao diện',
    'Hiện "Gộp ticket này vào TK-… ? Không hoàn tác được." với nút Gộp/Huỷ; Huỷ thì không đổi gì; Gộp thì toast "Đã gộp"',
    'MEDIUM'],
  ['r8-thread-staff', '[Lỗi] Hai người cùng sửa một ticket (xung đột phiên bản)',
    'Hai staff mở cùng ticket; người 1 đổi trạng thái; người 2 đổi ưu tiên khi chưa tải lại',
    'Giao diện',
    'Người 2 thấy toast báo lỗi, giao diện tải lại về dữ liệu mới, không ghi đè mù',
    'MEDIUM'],
  ['r8-thread-staff', '[Bảo mật/XSS] Nội dung tin nhắn là văn bản, không chạy mã',
    'Site gửi tin chứa <script>alert(1)</script> và <b>đậm</b>',
    'Giao diện cả hai phía',
    'Cả /support và /ticket hiển thị nguyên chuỗi, không thực thi, không in đậm',
    'HIGH'],

  // r9: toàn trang
  ['r9-cross', '[Responsive 768] /ticket và /support ở khổ máy tính bảng',
    'Mở hai trang ở 768 px',
    'Giao diện',
    'Không tràn ngang; /ticket hiện hàng đợi + danh sách, khung hội thoại; chạm ≥ 44 px ở nút chính',
    'MEDIUM'],
  ['r9-cross', '[Responsive 1280/1536] Bố cục 3 cột + cột phải',
    'Mở /ticket ở 1280 và 1536 px',
    'Giao diện',
    'Ba cột (hàng đợi 180 / danh sách 340 / hội thoại) cộng cột thông tin; không khoảng trống lạ, không cuộn kép',
    'LOW'],
  ['r9-cross', '[A11y] Bàn phím và nhãn ở /ticket và /support',
    'Dùng Tab/Shift+Tab/Enter/Esc: chuyển tab, chọn ticket, đổi trạng thái, mở chuông',
    'Giao diện',
    'Thứ tự focus hợp lý, focus nhìn thấy; nav hàng đợi có aria-label "Hàng đợi"; cột phải có aria-label "Thông tin ticket"; chuông có nhãn "Thông báo, N chưa đọc"',
    'LOW'],
  ['r9-cross', '[Giao diện sáng/tối] Toàn bộ /support và /ticket',
    'Chuyển sáng/tối, duyệt toàn bộ màn hình của hai trang',
    'Giao diện',
    `Không có chữ trắng trên nền trắng hay ngược lại; ${TXT}`,
    'MEDIUM'],
  ['r9-cross', '[Hiệu năng] Mạng chậm và gọi lặp',
    'Giả lập mạng 3G, mở /ticket, bấm liên tục nút Gửi/Khoá lại/Gửi yêu cầu',
    'Giao diện',
    'Có trạng thái chờ ("Đang gửi…", "Đang kiểm tra…"), không gửi đôi ticket/tin nhắn; số hàng đợi không nhấp nháy sai',
    'MEDIUM'],

  // ===== Đợt 2026-12-21: giao diện khớp artifact + âm báo cho staff (manage #2566, #2567) =====
  ['r7-inbox', '[Giao diện] Cột trái chia hai nhóm HÀNG ĐỢI và TRẠNG THÁI',
    'Mở /ticket ở màn ≥ 768 px',
    'Giao diện',
    'Nhóm "HÀNG ĐỢI": Của tôi, Đang theo dõi, Chưa giao, Sắp / đã quá hạn, Tất cả; nhóm "TRẠNG THÁI": Đang mở, Chờ site, Tạm giữ, Đã xử lý; mỗi mục có số bên phải; mục đang chọn nền xanh nhạt',
    'HIGH'],
  ['r7-inbox', '[Luồng chính] "Đang theo dõi" chỉ gồm ticket tôi đang theo dõi',
    'Staff A theo dõi 1 ticket (nằm trong era_ticket_follower, side staff); staff B không theo dõi; cả hai mở "Đang theo dõi"',
    'Giao diện + API',
    'A thấy đúng ticket đó và số = 1; B thấy "Không có ticket nào." và số = 0; GET /api/ticket/tickets?view=following cho cùng kết quả, vẫn đi qua phạm vi site của người gọi',
    'HIGH'],
  ['r7-inbox', '[Luồng chính] Nhóm TRẠNG THÁI lọc đúng và số khớp danh sách',
    'Có ticket ở các trạng thái Đang mở, Chờ site, Tạm giữ, Đã xử lý; lần lượt bấm từng mục trong nhóm TRẠNG THÁI',
    'Giao diện',
    'Danh sách chỉ gồm ticket đúng trạng thái đó (Chờ site dùng view pending_site, các mục còn lại dùng status=open|on_hold|resolved); số cạnh mục bằng số dòng khi bấm vào (dưới 31 ticket); "Đã đóng" không có mục riêng',
    'HIGH'],
  ['r7-inbox', '[Responsive 375] Ô chọn hàng đợi có nhóm',
    'Mở /ticket ở 375 px, mở ô chọn hàng đợi',
    'Giao diện',
    'Ô chọn có hai nhóm "HÀNG ĐỢI" và "TRẠNG THÁI" (optgroup) với đủ 9 mục; chọn mục thì danh sách đổi theo',
    'MEDIUM'],
  ['r7-inbox', '[Giao diện] Dòng ticket: chủ đề đậm lên đầu',
    'Xem một dòng ticket ở danh sách /ticket',
    'Giao diện',
    'Dòng 1: chủ đề đậm (cắt bằng ...) và thời gian bên phải; dòng 2: "mã · tên site"; dòng 3: nhãn trạng thái, ưu tiên (nếu khác Thường), SLA, "Cần trả lời"',
    'LOW'],
  ['r8-thread-staff', '[Giao diện] Tin của khách có viền, nhãn "Khách"',
    'Mở ticket có tin của site ở giao diện sáng và tối',
    'Giao diện',
    'Bong bóng tin khách nền trắng có viền xám rõ (không chìm vào nền khung), chân tin ghi "Khách · <thời gian>"; tin nhân viên xanh bên phải ghi "Nhân viên"',
    'MEDIUM'],
  ['r8-thread-staff', '[Giao diện] Tab "Trả lời khách" dạng viên đen',
    'Mở ticket, xem hai tab ở ô trả lời, bấm "Ghi chú nội bộ" rồi quay lại',
    'Giao diện',
    'Tab đang chọn của "Trả lời khách" là viên đen chữ trắng (đảo màu ở giao diện tối); "Ghi chú nội bộ" khi chọn là viên vàng; tab không chọn chữ xám',
    'LOW'],
  ['r8-thread-staff', '[Luồng chính] "Chèn mẫu trả lời" ở bên phải hàng tab, chỉ hiện khi có mẫu',
    'Lần 1: hệ thống chưa có mẫu trả lời. Lần 2: thêm một mẫu ở "Danh mục & mẫu", mở lại ticket',
    'Giao diện',
    'Lần 1: không có ô chọn mẫu; lần 2: có "Chèn mẫu trả lời ▾" căn phải ở hàng tab; chọn mẫu thì nội dung mẫu được nối vào ô trả lời (xuống dòng nếu đã có chữ)',
    'MEDIUM'],
  ['r3-site-thread', '[Giao diện] /support là một khung hai cột, nút gửi ở đầu cột trái',
    'Mở /support ở màn ≥ 768 px',
    'Giao diện',
    'Một khung bo góc chia hai cột (cột trái 360 px); đầu cột trái là nút "+ Gửi yêu cầu mới" rộng hết cột, cao ≥ 44 px, rồi tới tab "Đang xử lý"/"Đã xong" và danh sách; dưới 768 px hai phần xếp dọc',
    'HIGH'],
  ['r3-site-thread', '[Luồng chính] Dòng ticket có đoạn trích tin công khai cuối',
    'Staff trả lời công khai "Dòng một   dòng hai" rồi site mở /support; ticket khác có tin công khai dài hơn 90 ký tự',
    'Giao diện',
    'Dòng 2 của ticket: "TK-xxxxxx · <đoạn trích tin công khai cuối>", khoảng trắng và xuống dòng được gọn thành một dấu cách, tối đa 90 ký tự; ghi chú nội bộ KHÔNG bao giờ lộ ra đây',
    'HIGH'],
  ['r3-site-thread', '[Luồng chính] Đầu hội thoại có ưu tiên và trang gửi từ',
    'Mở ticket có context.url = https://shop.example.com/gio-hang, rồi ticket có context.url = /orders/1042 (không phải http/https), rồi ticket không có context',
    'Giao diện',
    'Dòng meta: "TK-… · Đang mở · Ưu tiên Thường · Gửi từ <url>"; url http/https là liên kết mở tab mới (noopener noreferrer), url khác hiện như chữ thường; không có context thì không có "Gửi từ"',
    'HIGH'],
  ['r3-site-thread', '[Bảo mật] "Gửi từ" không chạy mã',
    'Ticket có context.url = javascript:alert(1)',
    'Giao diện',
    'Chỉ hiển thị chữ, không phải thẻ <a>; bấm vào không làm gì',
    'CRITICAL'],
  ['r4-site-notify', '[Giao diện] Toast phản hồi mới nền tối, icon phao cứu sinh',
    'Chuông đang đóng; staff trả lời ticket của site',
    'Toast',
    'Toast nền tối (zinc-900) chữ trắng, có icon phao cứu sinh; tiêu đề "Có phản hồi mới cho yêu cầu hỗ trợ TK-…", mô tả là đoạn trích phản hồi chữ xám nhạt; các thông báo loại khác vẫn giữ kiểu toast cũ',
    'MEDIUM'],
  ['r4-site-notify', '[Luồng chính] Staff nghe âm báo khi site gửi ticket mới',
    'Staff mở /ticket (hoặc trang manage bất kỳ) và đã bấm vào trang ít nhất một lần; site gửi ticket mới',
    'Âm thanh',
    'Staff nghe hai nốt ngắn cùng lúc hiện toast "Mở"; ở trang ngoài /ticket nút nổi "Ticket (n)" tăng số',
    'CRITICAL'],
  ['r4-site-notify', '[Luồng chính] Staff nghe âm báo khi site trả lời ticket',
    'Như trên, site trả lời một ticket đang mở',
    'Âm thanh',
    'Hai nốt ngắn, danh sách và số hàng đợi cập nhật; nhiều sự kiện trong 1,5 giây chỉ kêu một lần',
    'HIGH'],
  ['r4-site-notify', '[Lỗi] Chưa bấm gì ở trang vẫn nghe được sau lần bấm đầu tiên',
    'Tải lại trang, KHÔNG bấm gì, nhận một thông báo (có thể im lặng do trình duyệt chặn); bấm vào trang một lần; nhận thông báo tiếp theo',
    'Âm thanh',
    'Sau lần bấm hoặc gõ phím đầu tiên bộ phát âm thanh được mở sẵn nên thông báo tiếp theo kêu bình thường (cả chuông dashboard của site lẫn listener của staff); không có lỗi trong console',
    'HIGH'],
  ['r4-site-notify', '[Luồng chính] Nút loa ở /ticket bật/tắt và dùng chung với chuông',
    'Ở /ticket bấm nút loa (đổi sang loa gạch, "Bật âm báo"), tải lại, mở /support và xem chuông ở header',
    'Giao diện + âm thanh',
    'Sau khi tắt: /ticket không kêu; lựa chọn lưu ở localStorage era:notification-sound = off và được giữ sau khi tải lại; chuông ở dashboard cũng ở trạng thái tắt; bật lại ở bất kỳ nơi nào thì cả hai cùng kêu; nút có aria-pressed và aria-label Tắt/Bật âm báo',
    'MEDIUM'],

  // ===== Đợt 2026-12-21 (2): sửa lỗi sau test staging (manage #2568, #2569, #2570) =====
  ['r9-cross', '[Luồng chính] Mở /ticket: listener của staff chạy ngay trên trang này',
    'Đăng nhập staff, mở /ticket (đã mở khoá), mở console: socket realtime của trang',
    'Trang',
    'Socket có listener `ticket:notify` (không phải 0) và chỉ một kết nối; sự kiện đến thì toast "Mở" hiện, danh sách hộp thư và số hàng đợi tự làm mới không cần tải lại; layout /ticket truyền ticketStaffUserId cho AppProviders',
    'CRITICAL'],
  ['r9-cross', '[Luồng chính] Ticket mới của site chưa có staff: admin nhận chuông, toast, âm báo',
    'Site chưa gán staff nào ở "Site & phân công", ticket sẽ ở "Chưa giao". Admin (super_admin) mở /ticket ở trình duyệt A; một tài khoản khác làm site gửi ticket mới ở trình duyệt B',
    'Thông báo',
    'Admin nhận dòng "Ticket mới TK-… · <site>" trong chuông của /ticket, toast có nút "Mở", nghe hai nốt âm báo (sau khi đã bấm vào trang một lần); staff support thường không nhận',
    'CRITICAL'],
  ['r9-cross', '[Luồng chính] Site chưa có staff: tin trả lời của site cũng báo cho admin',
    'Như trên, ticket chưa giao; site trả lời thêm một tin',
    'Thông báo',
    'Admin nhận "Site trả lời TK-… · <site>"; hai tin trong cùng một phút chỉ báo một lần (gộp theo phút)',
    'HIGH'],
  ['r9-cross', '[Biên] Site có lead hoặc ticket đã giao: chỉ người phụ trách nhận, admin không bị kéo vào',
    'Gán một staff làm lead của site (hoặc giao ticket cho một staff), site gửi ticket hoặc trả lời',
    'Thông báo',
    'Chỉ người được giao hoặc lead nhận; admin không phải người phụ trách không nhận gì (dự phòng chỉ chạy khi không còn ai nhận)',
    'HIGH'],
  ['r9-cross', '[Biên] Sự kiện do staff gây ra không kích hoạt dự phòng admin',
    'Ticket chưa giao, site chưa có staff; staff trả lời công khai hoặc đổi trạng thái',
    'Thông báo',
    'Không có thông báo nào cho admin (dự phòng chỉ áp cho ticket.created và message.site); site vẫn nhận chuông "Có phản hồi mới…"',
    'MEDIUM'],
  ['r9-cross', '[Biên] Người gây ra sự kiện không nhận thông báo của chính mình',
    'Một tài khoản vừa làm site (gửi ticket ở /support) vừa là admin staff mở /ticket',
    'Thông báo',
    'Không có thông báo, toast hay âm báo cho chính tài khoản đó ở cả hai phía; để thử âm báo cần hai tài khoản khác nhau',
    'MEDIUM'],
  ['r9-cross', '[Bảo mật] Ticket của site ngoài phạm vi staff không lộ qua thông báo',
    'Staff chỉ được gán site A; site B (chưa có staff) gửi ticket; staff đó không phải admin',
    'Thông báo',
    'Staff chỉ-site-A không nhận thông báo của ticket site B; admin nhận (dự phòng không mở rộng quyền xem của staff thường)',
    'HIGH'],
  ['r9-cross', '[Giao diện] Bảng chuông ở /ticket nằm ngay dưới nút chuông, đủ tiêu đề',
    'Ở /ticket bấm chuông ở màn 1280, 1536 và giao diện tối',
    'Giao diện',
    'Bảng thông báo mở ngay dưới nút chuông (cách vài px), thấy tiêu đề "Thông báo" và nút "Đánh dấu đã đọc", không trồi lên đầu trang, không che nút Khoá lại / loa; bấm ra ngoài hoặc bấm chuông lần nữa thì đóng',
    'HIGH'],
  ['r9-cross', '[Responsive 1280] Tab "Site & phân công" cùng độ rộng với Hộp thư',
    'Ở /ticket chuyển lần lượt các tab Hộp thư, Site & phân công, Báo cáo, Thông báo của tôi, Danh mục & mẫu ở màn 1280, 1536 và 741 px',
    'Giao diện',
    'Khung tiêu đề, dải tab và nội dung có cùng chiều rộng ở mọi tab (tối đa 1400 px, căn giữa), không co hẹp theo nội dung, không tràn ngang ở 741 px',
    'HIGH'],
  ['r8-thread-staff', '[Luồng chính] Ô "Gộp vào…" hiện ở mọi hàng đợi và khi mở ticket bằng đường dẫn',
    'Site có 2 ticket chưa đóng. Mở ticket thứ nhất bằng /ticket?open=<mã> khi hàng đợi đang là "Của tôi" (không chứa ticket này), rồi đổi sang hàng đợi khác',
    'Giao diện',
    'Ô "Gộp vào…" luôn có và liệt kê ticket cùng site chưa đóng, trừ chính nó (dạng "TK-… · chủ đề", tối đa 50), không phụ thuộc hàng đợi đang lọc; site chỉ có một ticket thì không có ô này',
    'HIGH'],
  ['r8-thread-staff', '[Luồng chính] Gộp ticket có id lớn vào ticket có id nhỏ',
    'Site có TK-000007 và TK-000008; mở TK-000008, chọn "Gộp vào… TK-000007", bấm "Gộp" ở thanh xác nhận',
    'Giao diện + API',
    'Toast "Đã gộp"; TK-000007 giữ trạng thái cũ, có đủ tin của cả hai ticket và dòng "Đã gộp TK-000008 vào ticket này"; TK-000008 sang "Đã đóng" với merged_into_id trỏ TK-000007; TK-000007 không bị đóng và không tự gộp vào chính nó',
    'CRITICAL'],
  ['r8-thread-staff', '[Luồng chính] Gộp ticket có id nhỏ vào ticket có id lớn',
    'Như trên nhưng nguồn là TK-000007, đích là TK-000008',
    'Giao diện + API',
    'Kết quả đúng chiều ngược lại: TK-000007 đóng và trỏ merged_into_id về TK-000008; tin và tệp đính kèm chuyển sang TK-000008',
    'HIGH'],
  ['r8-thread-staff', '[Luồng chính] Chọn rồi bấm "Huỷ" thì không gộp gì',
    'Chọn một ticket ở "Gộp vào…" rồi bấm "Huỷ"',
    'Giao diện',
    'Thanh xác nhận biến mất, ô chọn về "Gộp vào…", không có request gộp nào, hai ticket giữ nguyên',
    'LOW'],
  ['r8-thread-staff', '[Lỗi] Đích đã đóng hoặc nguồn đã đóng thì báo lỗi, không đổi dữ liệu',
    'Đóng ticket đích ở một cửa sổ khác rồi bấm "Gộp" ở cửa sổ này (hoặc ngược lại với ticket nguồn)',
    'Giao diện + API',
    'API trả 409; toast "Ticket đích đã đóng" (hoặc "Ticket nguồn đã đóng"); không có tin hay sự kiện nào bị chuyển, trạng thái hai ticket không đổi',
    'HIGH'],
  ['r8-thread-staff', '[Bảo mật] Gộp khác site hoặc ngoài phạm vi bị chặn',
    'Gọi trực tiếp POST /api/ticket/tickets/<mã>/merge với targetId của ticket site khác; và với staff chỉ-site-A gọi gộp ticket site B',
    'API',
    'Khác site: 400 CROSS_SITE; ngoài phạm vi staff: 404 như không tồn tại; chưa mở khoá: 403 TICKET_LOCKED; body không phải số nguyên dương: 400',
    'CRITICAL'],
  ['r8-thread-staff', '[Lỗi] Gộp ticket vào chính nó bị từ chối',
    'Gọi POST /api/ticket/tickets/<mã>/merge với targetId bằng id của chính ticket đó',
    'API',
    'API trả 400 SAME_TICKET; không đổi dữ liệu; ô "Gộp vào…" ở giao diện không liệt kê chính ticket đang mở',
    'MEDIUM'],
];

function validate() {
  const ids = new Set(NODES.map((n) => n.id));
  const seen = new Set();
  for (const [node, title, input, output, expected, priority] of CASES) {
    if (!ids.has(node)) throw new Error(`node không tồn tại: ${node}`);
    if (!title || title.length < 3) throw new Error(`title ngắn: ${title}`);
    if (!input || !output || !expected) throw new Error(`thiếu trường: ${title}`);
    if (!PRIORITIES.includes(priority)) throw new Error(`priority sai: ${title}`);
    const k = `${node}|${title}`;
    if (seen.has(k)) throw new Error(`trùng: ${k}`);
    seen.add(k);
  }
}

(async () => {
  validate();
  console.log(`dữ liệu hợp lệ: ${NODES.length} node, ${CASES.length} ca`);

  const env = {};
  fs.readFileSync(path.join(__dirname, '..', '.env.local'), 'utf8').split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) return;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    env[m[1]] = v;
  });
  const SCHEMA = env.PG_SCHEMA || 'era_tester';
  const pool = new Pool({
    host: env.PGHOST,
    port: Number(env.PGPORT) || 5432,
    database: env.PGDATABASE,
    user: env.ERA_TESTER_USER,
    password: env.ERA_TESTER_PASSWORD,
    ssl: env.PG_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  });

  const c = await pool.connect();
  try {
    const projectId = (await c.query(`SELECT id FROM ${SCHEMA}.era_tester_projects WHERE github_repo = $1 LIMIT 1`, [MANAGE_REPO])).rows[0]?.id;
    if (!projectId) throw new Error(`Không thấy project ${MANAGE_REPO}`);
    const testers = (await c.query(`SELECT id FROM ${SCHEMA}.era_tester_users WHERE status = 'ACTIVE' AND role IN ('QA','QC','TESTER') ORDER BY id`)).rows.map((r) => r.id);
    const creator = (await c.query(`SELECT id FROM ${SCHEMA}.era_tester_users WHERE status = 'ACTIVE' AND role IN ('DEVELOPER','SUPER_ADMIN','CTO','LEADER') ORDER BY id LIMIT 1`)).rows[0];
    if (!creator) throw new Error('Không có user ACTIVE để làm created_by');

    const mod = (await c.query(`SELECT id FROM ${SCHEMA}.era_tester_modules WHERE project_id = $1 AND name = $2 AND is_deleted IS NOT TRUE LIMIT 1`, [projectId, MODULE_NAME])).rows[0];
    const flow = mod ? (await c.query(`SELECT id FROM ${SCHEMA}.era_tester_flows WHERE module_id = $1 AND title = $2 AND is_deleted IS NOT TRUE LIMIT 1`, [mod.id, FLOW_TITLE])).rows[0] : null;
    const existing = flow ? (await c.query(`SELECT id, node_id, title, input_data, output_data, expected_result, actual_result, status, priority FROM ${SCHEMA}.era_tester_cases WHERE flow_id = $1 AND is_deleted IS NOT TRUE`, [flow.id])).rows : [];
    const keyOf = (n, t) => `${n}|${t}`;
    const have = new Map(existing.map((r) => [keyOf(r.node_id, r.title), r]));
    const untouched = (r) => r.actual_result === null && (r.status === 'NEW' || r.status === 'VERIFY');
    const planInsert = CASES.filter(([n, t]) => !have.has(keyOf(n, t)));
    const planUpdate = [];
    for (const [n, t, i, o, e, p] of CASES) {
      const r = have.get(keyOf(n, t));
      if (!r) continue;
      if (r.input_data === i && r.output_data === o && r.expected_result === e && r.priority === p) continue;
      if (untouched(r)) planUpdate.push({ r, w: { i, o, e, p } });
      else console.log(`  ! giữ nguyên (đã chạy) ${r.id} ${t}`);
    }
    console.log(`project ${projectId}; module ${mod ? mod.id : 'CHƯA CÓ (sẽ tạo)'}; flow ${flow ? flow.id : 'CHƯA CÓ (sẽ tạo)'}; đang có ${existing.length} ca; chèn ${planInsert.length}, cập nhật ${planUpdate.length}`);
    console.log(`testers (QA/QC/TESTER): ${testers.length}; created_by: ${creator.id}`);
    if (DRY) return console.log('--dry: không ghi');

    await c.query('BEGIN');
    let moduleId = mod?.id;
    if (moduleId) await c.query(`UPDATE ${SCHEMA}.era_tester_modules SET file_patterns = $2, assigned_testers = $3 WHERE id = $1`, [moduleId, FILE_PATTERNS, testers]);
    else moduleId = (await c.query(`INSERT INTO ${SCHEMA}.era_tester_modules (project_id, name, file_patterns, assigned_testers) VALUES ($1,$2,$3,$4) RETURNING id`, [projectId, MODULE_NAME, FILE_PATTERNS, testers])).rows[0].id;
    let flowId = flow?.id;
    if (flowId) await c.query(`UPDATE ${SCHEMA}.era_tester_flows SET nodes = $2, edges = $3 WHERE id = $1`, [flowId, JSON.stringify(NODES), JSON.stringify(EDGES)]);
    else flowId = (await c.query(`INSERT INTO ${SCHEMA}.era_tester_flows (module_id, title, nodes, edges) VALUES ($1,$2,$3,$4) RETURNING id`, [moduleId, FLOW_TITLE, JSON.stringify(NODES), JSON.stringify(EDGES)])).rows[0].id;

    const ids = [];
    for (const [n, t, i, o, e, p] of planInsert) {
      const r = await c.query(
        `INSERT INTO ${SCHEMA}.era_tester_cases (module_id, flow_id, node_id, title, input_data, output_data, expected_result, actual_result, status, priority, assigned_to, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,'NEW',$8,$9,$10) RETURNING id`,
        [moduleId, flowId, n, t, i, o, e, p, testers[0] ?? null, creator.id]
      );
      ids.push(r.rows[0].id);
    }
    for (const { r, w } of planUpdate) {
      await c.query(`UPDATE ${SCHEMA}.era_tester_cases SET input_data = $2, output_data = $3, expected_result = $4, priority = $5, updated_at = NOW() WHERE id = $1 AND actual_result IS NULL AND status IN ('NEW','VERIFY')`, [r.id, w.i, w.o, w.e, w.p]);
    }

    const nodeIds = NODES.map((n) => n.id);
    const bad = await c.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.era_tester_cases WHERE flow_id = $1 AND is_deleted IS NOT TRUE AND node_id <> ALL($2::text[])`, [flowId, nodeIds]);
    if (bad.rows[0].n > 0) throw new Error('có case trỏ node không tồn tại');
    const badEnum = await c.query(`SELECT count(*)::int AS n FROM ${SCHEMA}.era_tester_cases WHERE flow_id = $1 AND is_deleted IS NOT TRUE AND (status <> upper(status) OR priority <> upper(priority) OR coalesce(expected_result,'') = '')`, [flowId]);
    if (badEnum.rows[0].n > 0) throw new Error('có case sai chữ HOA status/priority hoặc thiếu expected_result');
    await c.query('COMMIT');
    console.log(`ĐÃ GHI. module ${moduleId}, flow ${flowId}: ca mới ${ids.length} (${ids.join(',')}), cập nhật ${planUpdate.length}`);
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    console.error('Lỗi:', e.message);
    process.exitCode = 1;
  } finally {
    c.release();
    await pool.end();
  }
})().catch((e) => {
  console.error('Lỗi:', e.message);
  process.exitCode = 1;
});
