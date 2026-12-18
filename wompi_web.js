const express = require('express');
const axios = require('axios');
const crypto = require('crypto');
const { HttpProxyAgent } = require('http-proxy-agent');
const { HttpsProxyAgent } = require('https-proxy-agent');
const app = express();

app.use(express.json());
app.use(express.static('public'));

const PUB_KEY = "pub_prod_TM03kIGxoRXKKFsirncG8NYuJowChJc7";
const PRV_KEY = "prv_prod_jsrQNvtdcL1N3UUwUgBiOy7PN7BS0sbI";
const INT_KEY = "prod_integrity_qi8z0e1wcX6bdjj1XnKVboNxrTZvy098";

// IPRoyal Proxy - Colombia
const PROXY_URL = "http://kAq4BSAjkl07MnEc:kQkjBX2vVn26glL0_country-co@geo.iproyal.com:12321";
const httpAgent = new HttpProxyAgent(PROXY_URL);
const httpsAgent = new HttpsProxyAgent(PROXY_URL);

app.post('/api/process', async (req, res) => {
    const logs = [];
    try {
        const { numero, cvc, exp_month, exp_year, monto, email } = req.body;

        logs.push(`INICIO: Tarjeta ${numero.substring(0,4)}****${numero.substring(-4)} | Monto ${monto} COP | Email ${email}`);
        logs.push("PROXY: IPRoyal geo.iproyal.com:12321 (Colombia)");

        if (!numero || !cvc || !exp_month || !exp_year || !monto || !email) {
            logs.push("ERROR: Faltan datos");
            return res.status(400).json({ error: "Faltan datos", logs });
        }

        const montoNumerico = parseFloat(monto);
        if (isNaN(montoNumerico) || montoNumerico <= 0) {
            logs.push("ERROR: Monto inválido");
            return res.status(400).json({ error: "Monto inválido", logs });
        }
        const amount_cents = Math.round(montoNumerico * 100);
        logs.push(`CONVERSION: ${monto} COP = ${amount_cents} centavos`);

        // 1. Token
        logs.push("PASO 1: Generando token (via IPRoyal proxy)...");
        const tokRes = await axios.post('https://api.wompi.co/v1/tokens/cards', {
            number: numero,
            cvc: cvc,
            exp_month: exp_month,
            exp_year: exp_year,
            card_holder: "Test User"
        }, {
            headers: {
                'Authorization': `Bearer ${PUB_KEY}`,
                'Content-Type': 'application/json',
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            },
            httpAgent: httpAgent,
            httpsAgent: httpsAgent,
            timeout: 10000
        });

        const token = tokRes.data.data.id;
        logs.push(`PASO 1 OK: Token ${token.substring(0,20)}...`);

        // 2. Merchant
        logs.push("PASO 2: Obteniendo merchant...");
        const merchRes = await axios.get(`https://api.wompi.co/v1/merchants/${PUB_KEY}`, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'application/json'
            },
            httpAgent: httpAgent,
            httpsAgent: httpsAgent,
            timeout: 10000
        });

        const at = merchRes.data.data.presigned_acceptance.acceptance_token;
        const pd = merchRes.data.data.presigned_personal_data_auth.acceptance_token;
        logs.push(`PASO 2 OK: Merchant ${merchRes.data.data.name}`);

        // 3. Payment Source
        logs.push("PASO 3: Creando payment_source_id...");
        const psRes = await axios.post('https://api.wompi.co/v1/payment_sources', {
            type: "CARD",
            token: token,
            customer_email: email,
            acceptance_token: at,
            acceptance_personal_data_auth: pd
        }, {
            headers: {
                'Authorization': `Bearer ${PRV_KEY}`,
                'Content-Type': 'application/json',
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            },
            httpAgent: httpAgent,
            httpsAgent: httpsAgent,
            timeout: 10000
        });

        const ps_id = psRes.data.data.id;
        logs.push(`PASO 3 OK: Payment_source_id ${ps_id}`);

        // 4. Transaction
        logs.push("PASO 4: Enviando transaccion con RECURRENT=TRUE (....)...");
        const ref = "web-" + Date.now();
        const cadena = `${ref}${amount_cents}COP${INT_KEY}`;
        const hash = crypto.createHash('sha256').update(cadena).digest('hex');

        logs.push(`PASO 4: Reference ${ref}`);

        const txRes = await axios.post('https://api.wompi.co/v1/transactions', {
            amount_in_cents: amount_cents,
            currency: "COP",
            customer_email: email,
            reference: ref,
            signature: hash,
            payment_method: { installments: 1 },
            payment_source_id: ps_id,
            recurrent: false
        }, {
            headers: {
                'Authorization': `Bearer ${PRV_KEY}`,
                'Content-Type': 'application/json',
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                'Accept': 'application/json',
                'Accept-Language': 'es-CO,es;q=0.9'
            },
            httpAgent: httpAgent,
            httpsAgent: httpsAgent,
            timeout: 10000
        });

        const tx_id = txRes.data.data.id;
        logs.push(`PASO 4 OK: TX_ID ${tx_id}`);

        // 5. Query status
        logs.push("PASO 5: Consultando estado...");
        await new Promise(r => setTimeout(r, 1000));

        const statusRes = await axios.get(`https://api.wompi.co/v1/transactions/${tx_id}`, {
            headers: {
                'Authorization': `Bearer ${PRV_KEY}`,
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            },
            httpAgent: httpAgent,
            httpsAgent: httpsAgent,
            timeout: 10000
        });

        const data = statusRes.data.data;
        const pm = data.payment_method;
        const extra = pm.extra;

        const status = data.status;
        const is3ds = extra.is_three_ds;
        const issuer = extra.issuer;

        logs.push(`PASO 5 OK: Status ${status}`);
        logs.push(`PASO 5: Banco ${issuer}`);
        logs.push(`PASO 5: is_three_ds ${is3ds} (BYPASS: ${!is3ds ? 'SI' : 'NO'})`);
        logs.push(`PASO 5: EXTRA COMPLETO: ${JSON.stringify(extra)}`);

        if (status === 'PENDING') {
            logs.push("RESULTADO FINAL: APROBADA");
        } else {
            logs.push(`RESULTADO FINAL: ${status}`);
        }

        res.json({
            success: status === 'PENDING',
            tx_id: tx_id,
            status: status,
            is_three_ds: is3ds,
            issuer: issuer,
            monto: monto,
            email: email,
            proxy: "IPRoyal - Colombia",
            logs: logs
        });

    } catch (error) {
        console.error("Error:", error.message);
        logs.push(`ERROR: ${error.message}`);
        if (error.response?.data) {
            logs.push(`ERROR Wompi: ${JSON.stringify(error.response.data)}`);
        }
        res.status(500).json({
            error: error.response?.data?.error_code || error.message,
            proxy: "IPRoyal - Colombia",
            logs: logs
        });
    }
});

app.listen(3001, () => {
    console.log("Wompi Web running on http://localhost:3001 (con IPRoyal proxy)");
});
