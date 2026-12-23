function calculateQrisServiceFee(subtotal, rateBps = 70, roundUpStep = 500) {
  const base = Math.round(Number(subtotal));
  if (!Number.isFinite(base) || base <= 0) return 0;

  const denom = 10000 - rateBps; // 9930 untuk 0,7%
  const exactTotal = Math.floor((base * 10000 + denom - 1) / denom);
  const roundedTotal =
    Math.floor((exactTotal + roundUpStep - 1) / roundUpStep) * roundUpStep;
  return roundedTotal - base;
}

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ message: 'Method tidak diizinkan.' });
  }

  const serverKey = (process.env.MIDTRANS_SERVER_KEY || '').trim();
  if (!serverKey) {
    return res
      .status(500)
      .json({ message: 'MIDTRANS_SERVER_KEY belum diatur di server.' });
  }

  const isProduction = process.env.MIDTRANS_IS_PRODUCTION === 'true';
  const midtransBaseUrl = isProduction
    ? 'https://api.midtrans.com'
    : 'https://api.sandbox.midtrans.com';

  let body;
  try {
    body =
      typeof req.body === 'string'
        ? JSON.parse(req.body || '{}')
        : req.body || {};
  } catch {
    return res.status(400).json({ message: 'Body JSON tidak valid.' });
  }

  const orderId = String(body.order_id || '').trim();
  if (
    !orderId ||
    orderId.length > 50 ||
    !/^[a-zA-Z0-9._~-]+$/.test(orderId)
  ) {
    return res.status(400).json({
      message: 'order_id tidak valid (maks. 50 karakter alfanumerik/strip).',
    });
  }

  const subtotal = Math.round(Number(body.subtotal ?? body.amount));
  if (!Number.isFinite(subtotal) || subtotal <= 0) {
    return res
      .status(400)
      .json({ message: 'Nominal subtotal harus lebih dari Rp 0.' });
  }

  // Hitung ulang di server (0,7% gross-up bulat ke atas kelipatan Rp 500)
  const serviceFee = calculateQrisServiceFee(subtotal, 70, 500);
  const grossAmount = subtotal + serviceFee;

  const itemDetails = [
    {
      id: 'BELANJA',
      price: subtotal,
      quantity: 1,
      name: 'Belanja BerasKila',
    },
  ];
  if (serviceFee > 0) {
    itemDetails.push({
      id: 'BIAYA-LAYANAN',
      price: serviceFee,
      quantity: 1,
      name: 'Biaya Layanan',
    });
  }

  const authHeader =
    'Basic ' + Buffer.from(`${serverKey}:`).toString('base64');

  try {
    const response = await fetch(`${midtransBaseUrl}/v2/charge`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: authHeader,
      },
      body: JSON.stringify({
        payment_type: 'qris',
        transaction_details: {
          order_id: orderId,
          gross_amount: grossAmount,
        },
        item_details: itemDetails,
        qris: {
          acquirer: 'gopay',
        },
        custom_expiry: {
          expiry_duration: 5,
          unit: 'minute',
        },
      }),
    });

    const data = await response.json();
    const statusCode = String(data.status_code || '');

    if (!response.ok || !statusCode.startsWith('2')) {
      return res.status(400).json({
        message:
          data.status_message ||
          `Midtrans menolak permintaan (${statusCode || response.status}).`,
      });
    }

    if (!data.qr_string) {
      return res.status(502).json({
        message: 'Midtrans tidak mengembalikan qr_string.',
      });
    }

    let expiresAtIso = new Date(Date.now() + 5 * 60 * 1000).toISOString();
    if (typeof data.expiry_time === 'string' && data.expiry_time.trim()) {
      const normalized = data.expiry_time.trim().replace(' ', 'T');
      expiresAtIso = /[zZ]|[+-]\d{2}:\d{2}$/.test(normalized)
        ? normalized
        : `${normalized}+07:00`;
    }

    return res.status(200).json({
      order_id: data.order_id || orderId,
      qr_string: data.qr_string,
      subtotal,
      service_fee: serviceFee,
      amount: grossAmount,
      expires_at: expiresAtIso,
    });
  } catch (err) {
    return res.status(502).json({
      message: 'Gagal menghubungi server Midtrans.',
      detail: err instanceof Error ? err.message : String(err),
    });
  }
};
