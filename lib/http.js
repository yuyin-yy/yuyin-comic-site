/** 统一的 JSON 响应工具：错误一律 { success:false, message }。 */
'use strict';

function bad(res, code, message) {
  return res.status(code).json({ success: false, message });
}

module.exports = { bad };
