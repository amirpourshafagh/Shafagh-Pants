import { authSchema, passwordHash, equal, digest, token, setAdmin } from './security.js';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function installAdmin(db, { json, body, uploadsDir }) {
  authSchema(db);
  if (process.env.NODE_ENV !== 'test') {
    db.exec(`CREATE TABLE IF NOT EXISTS app_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
    if (!db.prepare("SELECT 1 FROM app_meta WHERE key='wipe_admins_v1'").get()) {
      db.exec(`DELETE FROM admin_credentials; DELETE FROM admin_sessions; DELETE FROM login_limits;
        INSERT INTO app_meta(key,value) VALUES('wipe_admins_v1','1')`);
    }
    if (!db.prepare("SELECT 1 FROM app_meta WHERE key='wipe_admins_v2'").get()) {
      db.exec(`DELETE FROM admin_credentials; DELETE FROM admin_sessions; DELETE FROM login_limits;
        INSERT INTO app_meta(key,value) VALUES('wipe_admins_v2','1')`);
    }
    if (!db.prepare("SELECT 1 FROM app_meta WHERE key='wipe_admins_v3'").get()) {
      db.exec(`DELETE FROM admin_credentials; DELETE FROM admin_sessions; DELETE FROM login_limits;
        INSERT INTO app_meta(key,value) VALUES('wipe_admins_v3','1')`);
    }
    if (!db.prepare("SELECT 1 FROM app_meta WHERE key='wipe_admins_v4'").get()) {
      db.exec(`DELETE FROM admin_credentials; DELETE FROM admin_sessions; DELETE FROM login_limits;
        INSERT INTO app_meta(key,value) VALUES('wipe_admins_v4','1')`);
    }
    if (!db.prepare("SELECT 1 FROM app_meta WHERE key='wipe_admins_v5'").get()) {
      db.exec(`DELETE FROM admin_credentials; DELETE FROM admin_sessions; DELETE FROM login_limits;
        INSERT INTO app_meta(key,value) VALUES('wipe_admins_v5','1')`);
    }
    if (process.env.ADMIN_RESET === '1') {
      db.exec('DELETE FROM admin_credentials; DELETE FROM admin_sessions; DELETE FROM login_limits;');
    }
  }
  const columns = new Set(db.prepare('PRAGMA table_info(products)').all().map(c => c.name));
  for (const [name, definition] of Object.entries({active:'INTEGER NOT NULL DEFAULT 1',deleted_at:'TEXT',version:'INTEGER NOT NULL DEFAULT 1'})) {
    if (!columns.has(name)) db.exec(`ALTER TABLE products ADD COLUMN ${name} ${definition}`);
  }
  if (!db.prepare('PRAGMA table_info(orders)').all().some(c => c.name === 'tracking')) db.exec("ALTER TABLE orders ADD COLUMN tracking TEXT NOT NULL DEFAULT ''");
  db.exec(`CREATE TABLE IF NOT EXISTS categories(slug TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE);
  CREATE TABLE IF NOT EXISTS admin_audit(id INTEGER PRIMARY KEY,username TEXT NOT NULL,action TEXT NOT NULL,target TEXT NOT NULL,created_at TEXT DEFAULT CURRENT_TIMESTAMP);`);
  db.exec(`CREATE TABLE IF NOT EXISTS product_images(product_id INTEGER NOT NULL REFERENCES products(id),position INTEGER NOT NULL,url TEXT NOT NULL,PRIMARY KEY(product_id,position)); INSERT INTO product_images(product_id,position,url) SELECT id,0,image FROM products WHERE NOT EXISTS (SELECT 1 FROM product_images WHERE product_id=products.id);`);
  const labels = {pants:'شلوار زنانه',tops:'شومیز و بلوز',dresses:'لباس مجلسی',outerwear:'کت زنانه'};
  for (const row of db.prepare('SELECT DISTINCT category FROM products').all()) db.prepare('INSERT OR IGNORE INTO categories VALUES(?,?)').run(row.category, labels[row.category] || row.category);
  const fail = (message, status = 400) => { const e = Error(message); e.status = status; throw e; };
  const text = (v, label, min, max) => { if (typeof v !== 'string' || v.trim().length < min || v.trim().length > max) fail(`${label} باید بین ${min} و ${max} نویسه باشد.`); return v.trim(); };
  const integer = (v, label, min, max) => { if (!Number.isSafeInteger(v) || v < min || v > max) fail(`${label} معتبر نیست.`); return v; };
  const transact = fn => { db.exec('BEGIN IMMEDIATE'); try { const result = fn(); db.exec('COMMIT'); return result; } catch (e) { db.exec('ROLLBACK'); throw e; } };
  const audit = (session, action, target) => db.prepare('INSERT INTO admin_audit(username,action,target) VALUES(?,?,?)').run(session.username, action, String(target));
  const productList = () => db.prepare('SELECT * FROM products ORDER BY id DESC').all().map(p => ({...p, images:db.prepare('SELECT url FROM product_images WHERE product_id=? ORDER BY position').all(p.id).map(row=>row.url),variants:db.prepare('SELECT size,color,stock FROM variants WHERE product_id=? ORDER BY size,color').all(p.id)}));
  const secure = process.env.APP_ORIGIN?.startsWith('https:') === true;
  const cookieName = secure ? '__Host-shafagh_admin' : 'shafagh_admin';
  const cookie = (value, age) => `${cookieName}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${secure ? '; Secure' : ''}`;
  const sessionFor = req => {
    const value = (req.headers.cookie || '').split(';').map(s=>s.trim()).find(s=>s.startsWith(cookieName+'='))?.slice(cookieName.length+1);
    if (!value || !/^[a-f0-9]{64}$/.test(value)) return null;
    const row = db.prepare('SELECT * FROM admin_sessions WHERE token_hash=?').get(digest(value));
    if (!row) return null;
    if (row.expires < Date.now() || row.last_seen < Date.now() - 30*60*1000) { db.prepare('DELETE FROM admin_sessions WHERE token_hash=?').run(row.token_hash); return null; }
    db.prepare('UPDATE admin_sessions SET last_seen=? WHERE token_hash=?').run(Date.now(), row.token_hash);
    return row;
  };
  const validProduct = data => {
    if (!data || typeof data !== 'object') fail('اطلاعات محصول معتبر نیست.');
    const p = {name:text(data.name,'نام',2,150),category:text(data.category,'دسته‌بندی',1,60),description:text(data.description,'توضیحات',0,5000),tag:text(data.tag,'برچسب',0,40),price:integer(data.price,'قیمت',1,1000000000),old_price:data.old_price === null ? null : integer(data.old_price,'قیمت قبلی',1,1000000000),active:data.active};
    if (typeof p.active !== 'boolean') fail('وضعیت انتشار معتبر نیست.');
    if (p.old_price !== null && p.old_price <= p.price) fail('قیمت قبلی باید بیشتر از قیمت فروش باشد.');
    if (!db.prepare('SELECT slug FROM categories WHERE slug=?').get(p.category)) fail('دسته‌بندی پیدا نشد.');
    const images=data.images ?? [data.image];if(!Array.isArray(images)||images.length<1||images.length>10)fail('بین ۱ تا ۱۰ تصویر انتخاب کنید.');
    p.images=images.map(value=>{const path=text(value,'آدرس تصویر',1,2000);if(/^\/uploads\/[a-f0-9]{32}\.(jpg|png|webp)$/.test(path)){if(!uploadsDir||!existsSync(resolve(uploadsDir,path.slice('/uploads/'.length))))fail('فایل تصویر پیدا نشد.');return path;}let image;try{image=new URL(path);}catch{fail('آدرس تصویر معتبر نیست.');}if(image.protocol!=='https:'||image.username||image.password)fail('برای تصویر از آدرس HTTPS بدون اطلاعات ورود استفاده کنید.');return image.href;});p.image=p.images[0];
    if (!Array.isArray(data.variants) || data.variants.length < 1 || data.variants.length > 100) fail('بین ۱ تا ۱۰۰ ترکیب سایز و رنگ وارد کنید.');
    const keys = new Set();
    p.variants = data.variants.map(v=>{const size=text(v.size,'سایز',1,30),color=text(v.color,'رنگ',1,40),stock=integer(v.stock,'موجودی',0,100000);const key=JSON.stringify([size,color]);if(keys.has(key))fail('ترکیب سایز و رنگ تکراری است.');keys.add(key);return {size,color,stock};});
    return p;
  };
  let loginBusy = false;
  return async function handleAdmin(req, res, url) {
    if (url.pathname === '/api/categories' && req.method === 'GET') { json(res,200,db.prepare('SELECT * FROM categories ORDER BY rowid').all().filter(c=>c.slug!=='dresses'&&c.slug!=='outerwear')); return true; }
    if (!url.pathname.startsWith('/api/admin/')) return false;
    try {
      const write = !['GET','HEAD'].includes(req.method);
      if (url.pathname === '/api/admin/setup' && ['GET','HEAD'].includes(req.method)) {
        json(res, 200, { needed: !db.prepare('SELECT id FROM admin_credentials WHERE id=1').get() });
        return true;
      }
      if (write) {
        const origin = req.headers.origin;
        let allowed = false;
        try {
          const incoming = origin ? new URL(origin) : null;
          const hostOf = value => String(value||'').split(':')[0].replace(/^www\./i,'').toLowerCase();
          if (incoming && process.env.APP_ORIGIN) allowed = hostOf(incoming.hostname) === hostOf(new URL(process.env.APP_ORIGIN).hostname);
          else if (incoming) allowed = hostOf(incoming.host) === hostOf(req.headers.host);
        } catch { allowed = false; }
        if (!allowed || req.headers['sec-fetch-site'] === 'cross-site') fail('درخواست از مبدأ مجاز ارسال نشده است.',403);
        if (!req.headers['content-type']?.startsWith('application/json')) fail('نوع درخواست باید JSON باشد.',415);
      }
      if (url.pathname === '/api/admin/setup' && req.method === 'POST') {
        if (db.prepare('SELECT id FROM admin_credentials WHERE id=1').get()) fail('مدیر قبلاً ساخته شده است.',409);
        const data=await body(req);
        const username=String(data.username||'').trim();
        const password=String(data.password||'');
        if (password !== String(data.confirm||'')) fail('تکرار رمز با رمز یکسان نیست.');
        try { await setAdmin(db, username, password); } catch (error) { fail(error.message); }
        const now=Date.now(), value=token(), csrf=token();
        const saved=db.prepare('SELECT username FROM admin_credentials WHERE id=1').get();
        db.prepare('INSERT INTO admin_sessions VALUES(?,?,?,?,?)').run(digest(value),csrf,saved.username,now+8*60*60*1000,now);
        res.setHeader('Set-Cookie',cookie(value,8*60*60));audit(saved,'login','session');
        json(res,200,{username:saved.username,csrf});return true;
      }
      if (url.pathname === '/api/admin/login' && req.method === 'POST') {
        const key=req.socket.remoteAddress || 'local', now=Date.now();
        db.prepare('DELETE FROM login_limits WHERE until_time<?').run(now);
        const limit=db.prepare('SELECT * FROM login_limits WHERE key=?').get(key);
        if (limit?.count >= 5) { res.setHeader('Retry-After',String(Math.ceil((limit.until_time-now)/1000))); fail('تلاش‌های ورود زیاد است؛ ۱۵ دقیقه بعد دوباره امتحان کنید.',429); }
        if (loginBusy) fail('ورود در حال بررسی است؛ کمی بعد تلاش کنید.',429);
        const data=await body(req);
        const credentials=db.prepare('SELECT * FROM admin_credentials WHERE id=1').get();
        if (!credentials) fail('مدیر هنوز ساخته نشده است. در ترمینال پروژه npm run admin:setup را اجرا کنید.',503);
        const username=typeof data.username==='string'?data.username.trim():'';
        if (typeof data.password !== 'string' || data.password.length > 128 || username.length<3||username.length>40) fail('اطلاعات ورود معتبر نیست.');
        db.prepare('INSERT INTO login_limits VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET count=count+1').run(key,now+15*60*1000);
        loginBusy=true; let verified;
        try { const candidate=await passwordHash(data.password,credentials.salt);verified=equal(candidate.hash,credentials.hash)&&equal(username,credentials.username); } finally { loginBusy=false; }
        if (!verified) fail('نام کاربری یا رمز عبور نادرست است.',401);
        // A local password reset during verification must invalidate this attempt.
        if (!equal(db.prepare('SELECT hash FROM admin_credentials WHERE id=1').get()?.hash,credentials.hash)) fail('رمز تغییر کرده است؛ دوباره وارد شوید.',401);
        db.prepare('DELETE FROM login_limits WHERE key=?').run(key);
        db.prepare('DELETE FROM admin_sessions WHERE expires<? OR last_seen<?').run(now,now-30*60*1000);
        const previous=sessionFor(req);if(previous)db.prepare('DELETE FROM admin_sessions WHERE token_hash=?').run(previous.token_hash);
        const value=token(),csrf=token();
        db.prepare('INSERT INTO admin_sessions VALUES(?,?,?,?,?)').run(digest(value),csrf,credentials.username,now+8*60*60*1000,now);
        res.setHeader('Set-Cookie',cookie(value,8*60*60));audit(credentials,'login','session');
        json(res,200,{username:credentials.username,csrf});return true;
      }
      const session=sessionFor(req);if(!session)fail('نشست ورود معتبر نیست. دوباره وارد شوید.',401);
      if(write && !equal(req.headers['x-csrf-token'],session.csrf))fail('توکن امنیتی معتبر نیست؛ صفحه را تازه کنید.',403);
      if(url.pathname==='/api/admin/session' && req.method==='GET'){json(res,200,{username:session.username,csrf:session.csrf});return true;}
      if(url.pathname==='/api/admin/logout' && req.method==='POST'){db.prepare('DELETE FROM admin_sessions WHERE token_hash=?').run(session.token_hash);res.setHeader('Set-Cookie',cookie('',0));json(res,200,{ok:true});return true;}
      if(url.pathname==='/api/admin/uploads' && req.method==='POST'){const data=await body(req);if(!uploadsDir||typeof data.image!=='string'||data.image.length>7000000||!/^[A-Za-z0-9+/]+={0,2}$/.test(data.image))fail('فایل تصویر معتبر نیست.');const bytes=Buffer.from(data.image,'base64');if(bytes.length>5*1024*1024)fail('حجم تصویر باید حداکثر ۵ مگابایت باشد.');let ext;if(bytes.length>3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)ext='jpg';else if(bytes.length>8&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))ext='png';else if(bytes.length>12&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')ext='webp';else fail('فقط تصاویر JPEG، PNG و WebP پذیرفته می‌شوند.');mkdirSync(uploadsDir,{recursive:true});const filename=randomBytes(16).toString('hex')+'.'+ext;writeFileSync(resolve(uploadsDir,filename),bytes,{flag:'wx'});json(res,201,{url:'/uploads/'+filename});return true;}
      if(url.pathname==='/api/admin/products' && req.method==='GET'){json(res,200,productList());return true;}
      const productMatch=url.pathname.match(/^\/api\/admin\/products\/(\d+)$/);
      if((url.pathname==='/api/admin/products' && req.method==='POST') || (productMatch && req.method==='PUT')){
        const data=await body(req),p=validProduct(data),id=productMatch?Number(productMatch[1]):null;
        const saved=transact(()=>{
          let target=id;
          if(id){const old=db.prepare('SELECT * FROM products WHERE id=?').get(id);if(!old)fail('محصول پیدا نشد.',404);if(old.deleted_at)fail('ابتدا محصول را بازیابی کنید.',409);if(data.version!==old.version)fail('محصول یا موجودی تغییر کرده است؛ فهرست را تازه کنید و دوباره ویرایش کنید.',409);
            db.prepare('UPDATE products SET name=?,category=?,price=?,old_price=?,image=?,description=?,tag=?,active=?,version=version+1 WHERE id=?').run(p.name,p.category,p.price,p.old_price,p.image,p.description,p.tag,Number(p.active),id);
            db.prepare('DELETE FROM variants WHERE product_id=?').run(id);
          }else{target=Number(db.prepare('INSERT INTO products(name,category,price,old_price,image,description,tag,active) VALUES(?,?,?,?,?,?,?,?)').run(p.name,p.category,p.price,p.old_price,p.image,p.description,p.tag,Number(p.active)).lastInsertRowid);}
          db.prepare('DELETE FROM product_images WHERE product_id=?').run(target);p.images.forEach((image,index)=>db.prepare('INSERT INTO product_images VALUES(?,?,?)').run(target,index,image));
          for(const v of p.variants)db.prepare('INSERT INTO variants VALUES(?,?,?,?)').run(target,v.size,v.color,v.stock);
          audit(session,id?'product.update':'product.create',target);return target;
        });json(res,id?200:201,{id:saved});return true;
      }
      if(productMatch && ['DELETE','PATCH'].includes(req.method)){
        const data=await body(req),id=Number(productMatch[1]);
        transact(()=>{const p=db.prepare('SELECT * FROM products WHERE id=?').get(id);if(!p)fail('محصول پیدا نشد.',404);if(data.version!==p.version)fail('محصول تغییر کرده است؛ صفحه را تازه کنید.',409);
          if(req.method==='DELETE'){db.prepare("UPDATE products SET deleted_at=CURRENT_TIMESTAMP,active=0,version=version+1 WHERE id=?").run(id);audit(session,'product.archive',id);}
          else{if(!p.deleted_at)fail('محصول حذف نشده است.',409);db.prepare('UPDATE products SET deleted_at=NULL,active=0,version=version+1 WHERE id=?').run(id);audit(session,'product.restore',id);}
        });json(res,200,{ok:true});return true;
      }
      if(url.pathname==='/api/admin/categories' && req.method==='GET'){json(res,200,db.prepare('SELECT c.*,COUNT(p.id) AS product_count FROM categories c LEFT JOIN products p ON p.category=c.slug GROUP BY c.slug ORDER BY c.rowid').all());return true;}
      const catMatch=url.pathname.match(/^\/api\/admin\/categories\/([a-z0-9-]+)$/);
      if((url.pathname==='/api/admin/categories' && req.method==='POST') || (catMatch && req.method==='PUT')){
        const data=await body(req),name=text(data.name,'نام دسته‌بندی',2,60),slug=catMatch?catMatch[1]:text(data.slug,'شناسه',1,60);
        if(!/^[a-z][a-z0-9-]{0,59}$/.test(slug)||slug==='all')fail('شناسه باید با حرف انگلیسی شروع شود و فقط حروف کوچک، عدد و خط تیره داشته باشد.');
        transact(()=>{if(catMatch){if(!db.prepare('SELECT slug FROM categories WHERE slug=?').get(slug))fail('دسته‌بندی پیدا نشد.',404);db.prepare('UPDATE categories SET name=? WHERE slug=?').run(name,slug);}else db.prepare('INSERT INTO categories VALUES(?,?)').run(slug,name);audit(session,catMatch?'category.update':'category.create',slug);});json(res,200,{ok:true});return true;
      }
      if(catMatch && req.method==='DELETE'){
        transact(()=>{if(db.prepare('SELECT id FROM products WHERE category=? LIMIT 1').get(catMatch[1]))fail('این دسته محصول دارد؛ ابتدا دسته محصولات (حتی حذف‌شده‌ها) را تغییر دهید.',409);if(!db.prepare('DELETE FROM categories WHERE slug=?').run(catMatch[1]).changes)fail('دسته‌بندی پیدا نشد.',404);audit(session,'category.delete',catMatch[1]);});json(res,200,{ok:true});return true;
      }
      if(url.pathname==='/api/admin/orders' && req.method==='GET'){json(res,200,db.prepare('SELECT * FROM orders ORDER BY created_at DESC').all().map(o=>({...o,items:db.prepare('SELECT * FROM order_items WHERE order_id=?').all(o.id)})));return true;}
      const orderMatch=url.pathname.match(/^\/api\/admin\/orders\/(SH-[A-F0-9]+)$/);
      if(orderMatch && req.method==='PATCH'){
        const data=await body(req),tracking=text(data.tracking??'','کد رهگیری',0,100);
        transact(()=>{const o=db.prepare('SELECT * FROM orders WHERE id=?').get(orderMatch[1]);if(!o)fail('سفارش پیدا نشد.',404);if(o.status!==data.previous_status)fail('سفارش تغییر کرده است؛ صفحه را تازه کنید.',409);
          const next={pending:['processing','cancelled'],processing:['shipped','cancelled'],shipped:['delivered'],delivered:[],cancelled:[]};
          if(data.status!==o.status && !next[o.status]?.includes(data.status))fail('تغییر وضعیت مجاز نیست.',409);
          if(['shipped','delivered'].includes(data.status)&&!tracking)fail('کد رهگیری ارسال لازم است.');
          if(data.status==='cancelled'&&o.status!=='cancelled')for(const i of db.prepare('SELECT * FROM order_items WHERE order_id=?').all(o.id)){
            db.prepare('INSERT INTO variants VALUES(?,?,?,?) ON CONFLICT(product_id,size,color) DO UPDATE SET stock=stock+excluded.stock').run(i.product_id,i.size,i.color,i.quantity);
            db.prepare('UPDATE products SET version=version+1 WHERE id=?').run(i.product_id);
          }
          db.prepare('UPDATE orders SET status=?,tracking=? WHERE id=?').run(data.status,tracking,o.id);audit(session,'order.'+data.status,o.id);
        });json(res,200,{ok:true});return true;
      }
      if(url.pathname==='/api/admin/audit' && req.method==='GET'){json(res,200,db.prepare('SELECT * FROM admin_audit ORDER BY id DESC LIMIT 100').all());return true;}
      fail('مسیر پیدا نشد.',404);
    }catch(e){json(res,e.status||400,{error:e.status?e.message:e.code?.includes('SQLITE')?'اطلاعات تکراری یا ناسازگار است. نام و شناسه را بررسی کنید.':'اطلاعات درخواست معتبر نیست.'});return true;}
  };
}
