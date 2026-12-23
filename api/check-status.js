module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  if (req.method !== 'GET') {
    return res.status(405).json({ message: 'Method tidak diizinkan.' });
  }

  const serverKey = (process.env.MIDTRANS_SERVER_KEY || '').trim();
  if (!serverKey) {
    return res
      .status(500)
      .json({ message: 'MIDTRANS_SERVER_KEY belum diatur di server.' });
  }

  const orderId = String(req.query.order_id || '').trim();
  if (
    !orderId ||
    orderId.length > 50 ||
    !/^[a-zA-Z0-9._~-]+$/.test(orderId)
  ) {
    return res.status(400).json({ message: 'order_id tidak valid.' });
  }

  const isProduction = process.env.MIDTRANS_IS_PRODUCTION === 'true';
  const midtransBaseUrl = isProduction
    ? 'https://api.midtrans.com'
    : 'https://api.sandbox.midtrans.com';

  const authHeader =
    'Basic ' + Buffer.from(`${serverKey}:`).toString('base64');

  try {
    const response = await fetch(
      `${midtransBaseUrl}/v2/${encodeURIComponent(orderId)}/status`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: authHeader,
        },
      }
    );

    const data = await response.json();
    const statusCode = String(data.status_code || '');

    if (statusCode === '404') {
      return res.status(404).json({
        status: 'failed',
        message: 'Transaksi QRIS belum ditemukan di Midtrans.',
      });
    }

    if (!response.ok || statusCode.startsWith('4') || statusCode.startsWith('5')) {
      return res.status(400).json({
        status: 'failed',
        message: data.status_message || 'Gagal membaca status Midtrans.',
      });
    }

    const txStatus = String(data.transaction_status || '').toLowerCase();
    const fraudStatus = String(data.fraud_status || '').toLowerCase();

    let status = 'pending';
    let message = 'Menunggu pembayaran dari pembeli...';

    if (
      txStatus === 'settlement' ||
      (txStatus === 'capture' && fraudStatus !== 'challenge')
    ) {
      status = 'paid';
      message = 'Pembayaran berhasil diterima.';
    } else if (txStatus === 'expire' || txStatus === 'cancel') {
      status = 'expired';
      message = 'Waktu pembayaran QRIS telah habis atau dibatalkan.';
    } else if (txStatus === 'deny' || txStatus === 'failure') {
      status = 'failed';
      message = 'Pembayaran ditolak atau gagal.';
    }

    return res.status(200).json({
      order_id: data.order_id || orderId,
      status,
      transaction_status: txStatus,
      gross_amount: data.gross_amount ? Number(data.gross_amount) : undefined,
      message,
    });
  } catch (err) {
    return res.status(502).json({
      message: 'Gagal mengecek status ke server Midtrans.',
      detail: err instanceof Error ? err.message : String(err),
    });
  }
};
