/** The PHP library pack, as it ships: the built library/php.mjs run on made-up projects. */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readLibrary } from '../src/system/kit/library.js';
import { tableFor } from '../library-src/php/models.js';
import { runSystem } from '../src/system/runtime/run.js';
import { lightModel } from '../src/system/testing.js';
import type { LayPack, SystemModel } from '../src/system/types.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const BUILT = path.join(ROOT, 'library', 'php.mjs');
const made: string[] = [];

function project(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lay-php-'));
  made.push(root);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  return root;
}

async function scan(root: string, log?: string[]): Promise<SystemModel> {
  const pack = ((await import(pathToFileURL(BUILT).href)) as { default: LayPack }).default;
  return runSystem({ root, model: await lightModel(root), localPacks: false, extraPacks: [pack], ...(log ? { onProgress: (line: string) => log.push(line) } : {}) });
}

const php = (body: string) => `<?php\n\n${body}\n`;
const inNamespace = (ns: string, uses: string[], body: string) => php(`namespace ${ns};\n\n${uses.map((u) => `use ${u};`).join('\n')}\n\n${body}`);
const controller = (name: string, uses: string[], body: string) => inNamespace('App\\Http\\Controllers', uses, `class ${name} extends Controller\n{\n${body}\n}`);
const model = (name: string, body = '') => inNamespace('App\\Models', ['Illuminate\\Database\\Eloquent\\Model'], `class ${name} extends Model\n{\n${body}\n}`);

const SHOP: Record<string, string> = {
  'web/composer.json': JSON.stringify(
    {
      name: 'laravel/laravel',
      require: { 'laravel/framework': '^12', 'inertiajs/inertia-laravel': '^2', 'tightenco/ziggy': '^2', 'laravel/cashier': '^15', 'resend/resend-php': '^0.14', 'laravel/sanctum': '^4' },
      autoload: { 'psr-4': { 'App\\': 'app/' } },
    },
    null,
    2,
  ),
  'web/package.json': '{"name":"shop-web","dependencies":{"@inertiajs/react":"1","ziggy-js":"2","axios":"1","react":"19"}}',
  'web/.env.example': 'APP_NAME=Shop\n',
  'web/bootstrap/app.php': php(`use App\\Console\\Commands\\ExpireOrders;
use App\\Jobs\\PruneCarts;
use Illuminate\\Console\\Scheduling\\Schedule;
use Illuminate\\Foundation\\Application;

return Application::configure(basePath: dirname(__DIR__))
    ->withRouting(
        web: __DIR__.'/../routes/web.php',
        api: __DIR__.'/../routes/api.php',
        commands: __DIR__.'/../routes/console.php',
        then: function (): void {
            foreach (glob(__DIR__.'/../routes/modules/*.php') ?: [] as $module) {
                require $module;
            }
        },
    )
    ->withSchedule(function (Schedule $schedule): void {
        $schedule->command(ExpireOrders::class)->everyFiveMinutes()->withoutOverlapping();
        $schedule->job(new PruneCarts)->dailyAt('02:30');
    })
    ->create();`),
  'web/routes/web.php': php(`use App\\Http\\Controllers\\EventController;
use App\\Http\\Controllers\\GhostController;
use App\\Http\\Controllers\\OrderController;
use Illuminate\\Support\\Facades\\Route;
use Inertia\\Inertia;

Route::get('/', fn () => Inertia::render('Home'))->name('home');
Route::view('/about', 'about')->name('about');
Route::controller(EventController::class)->group(function () {
    Route::get('/events', 'index')->name('events.index');
    Route::get('/events/{event}', 'show')->name('events.show');
    Route::post('/events', 'store')->name('events.store');
});
Route::resource('orders', OrderController::class)->only(['index', 'store', 'update']);
Route::match(['get', 'post'], '/search/{term?}', [EventController::class, 'index']);
Route::get('/gone', [EventController::class, 'vanished']);
Route::get('/ghost', GhostController::class);
Route::get('/old', function () {
    return redirect()->route('nowhere.at.all');
});
Route::get('/dynamic', function (string $to) {
    return redirect()->route("admin.{$to}");
});`),
  'web/routes/modules/reports.php': php(`use Illuminate\\Support\\Facades\\DB;
use Illuminate\\Support\\Facades\\Route;

Route::middleware(['auth', 'verified'])->prefix('admin')->name('admin.')->group(function () {
    Route::get('/reports', function () {
        $rows = DB::table('order_lines')->join('orders', 'orders.id', '=', 'order_lines.order_id')->get();

        return view('reports.sales', compact('rows'));
    })->name('reports');
});`),
  'web/routes/api.php': php(`use App\\Http\\Controllers\\CheckInController;
use Illuminate\\Support\\Facades\\Route;

Route::post('/events/{event}/check-in', CheckInController::class)->name('checkin')->middleware('auth:sanctum');`),
  'web/routes/console.php': php(`use Illuminate\\Support\\Facades\\Artisan;
use Illuminate\\Support\\Facades\\DB;
use Illuminate\\Support\\Facades\\Schedule;

// a frequency set on a group is every command's in it
Schedule::weeklyOn(1, '8:00')->onOneServer()->group(fn () => [
    Schedule::command('orders:expire'),
]);

Artisan::command('carts:count', function () {
    $this->info(DB::table('carts')->count());
})->hourly();`),

  'web/app/Http/Controllers/Controller.php': inNamespace('App\\Http\\Controllers', [], 'abstract class Controller\n{\n}'),
  'web/app/Http/Controllers/EventController.php': controller(
    'EventController',
    ['App\\Models\\Event', 'App\\Services\\Geo', 'Inertia\\Inertia'],
    `    public function __construct(private Geo $geo) {}

    public function index()
    {
        return Inertia::render('Events/Index', ['events' => Event::query()->where('live', true)->paginate()]);
    }

    public function show(Event $event)
    {
        $event->load('tickets');

        return Inertia::render('Events/Show', ['event' => $event, 'place' => $this->geo->lookup($event->venue)]);
    }

    public function store()
    {
        $event = Event::create(request()->all());
        $event->organisers()->attach(auth()->user());

        return to_route('events.show', $event);
    }`,
  ),
  'web/app/Http/Controllers/OrderController.php': controller(
    'OrderController',
    ['App\\Models\\Order', 'App\\Jobs\\SendReceipt'],
    `    public function index()
    {
        return inertia('Orders/Index', ['orders' => Order::all()]);
    }

    public function store()
    {
        $order = new Order();
        $order->save();
        SendReceipt::dispatch($order);

        return inertia('Orders/Nope');
    }

    public function update(Order $order)
    {
        $order->update(['paid' => true]);
    }`,
  ),
  'web/app/Http/Controllers/CheckInController.php': controller(
    'CheckInController',
    ['App\\Events\\TicketScanned', 'App\\Models\\Event', 'App\\Services\\Door'],
    `    public function __invoke(Event $event, Door $door)
    {
        $ticket = $door->admit($event);
        event(new TicketScanned($ticket));
    }`,
  ),

  'web/app/Models/Event.php': model(
    'Event',
    `    public function tickets()
    {
        return $this->hasMany(Ticket::class);
    }

    public function organisers()
    {
        return $this->belongsToMany(User::class);
    }`,
  ),
  'web/app/Models/Ticket.php': model('Ticket', "    protected $table = 'event_tickets';"),
  'web/app/Models/Order.php': model('Order'),
  'web/app/Models/User.php': inNamespace('App\\Models', ['Illuminate\\Foundation\\Auth\\User as Authenticatable'], 'class User extends Authenticatable\n{\n}'),

  // two services that call each other: following them has to end
  'web/app/Services/Door.php': inNamespace(
    'App\\Services',
    ['App\\Models\\Event'],
    `class Door
{
    public function __construct(private Log $log) {}

    public function admit(Event $event)
    {
        $this->log->note($event);

        return $event->tickets()->where('used', false)->first()->update(['used' => true]);
    }
}`,
  ),
  'web/app/Services/Log.php': inNamespace(
    'App\\Services',
    ['App\\Models\\Event'],
    `class Log
{
    public function note(Event $event)
    {
        app(Door::class)->admit($event);
    }
}`,
  ),
  'web/app/Services/Geo.php': inNamespace(
    'App\\Services',
    ['Illuminate\\Support\\Facades\\Http'],
    `class Geo
{
    public function lookup(string $venue)
    {
        return Http::timeout(5)->get(config('services.geo.url').'/lookup', ['q' => $venue]);
    }

    public function secret()
    {
        return env('WEBHOOK_SECRET');
    }
}`,
  ),
  'web/config/services.php': php(`return [
    'geo' => ['url' => env('GEO_URL', 'https://geo.acme.io/v1')],
];`),

  'web/app/Events/TicketScanned.php': inNamespace('App\\Events', [], 'class TicketScanned\n{\n    public function __construct(public $ticket) {}\n}'),
  'web/app/Listeners/CountScan.php': inNamespace(
    'App\\Listeners',
    ['App\\Events\\TicketScanned', 'Illuminate\\Support\\Facades\\DB'],
    `class CountScan
{
    public function handle(TicketScanned $scanned): void
    {
        DB::table('scan_totals')->increment('total');
    }
}`,
  ),
  'web/app/Jobs/SendReceipt.php': inNamespace(
    'App\\Jobs',
    ['App\\Mail\\Receipt', 'Illuminate\\Contracts\\Queue\\ShouldQueue', 'Illuminate\\Support\\Facades\\Mail'],
    `class SendReceipt implements ShouldQueue
{
    public function __construct(public $order) {}

    public function handle(): void
    {
        Mail::to($this->order->email)->send(new Receipt($this->order));
    }
}`,
  ),
  'web/app/Jobs/PruneCarts.php': inNamespace(
    'App\\Jobs',
    ['Illuminate\\Contracts\\Queue\\ShouldQueue', 'Illuminate\\Support\\Facades\\DB'],
    `class PruneCarts implements ShouldQueue
{
    public function handle(): void
    {
        DB::table('carts')->where('old', true)->delete();
    }
}`,
  ),
  'web/app/Mail/Receipt.php': inNamespace(
    'App\\Mail',
    ['Illuminate\\Mail\\Mailable'],
    `class Receipt extends Mailable
{
    public function content()
    {
        return new Content(view: 'emails.receipt');
    }
}`,
  ),
  'web/app/Console/Commands/ExpireOrders.php': inNamespace(
    'App\\Console\\Commands',
    ['App\\Models\\Order', 'Illuminate\\Console\\Command'],
    `class ExpireOrders extends Command
{
    protected $signature = 'orders:expire {--force}';

    public function handle(): void
    {
        Order::where('paid', false)->delete();
    }
}`,
  ),
  'web/app/Broken.php': php('class Broken {\n    public function ( {{{'),

  'web/resources/js/Pages/Home.jsx': 'export default function Home() { return null; }\n',
  'web/resources/js/Pages/Events/Index.jsx': "import { Link } from '@inertiajs/react';\nexport default function Index() { return <Link href={route('events.show', 1)}>Open</Link>; }\n",
  'web/resources/js/Pages/Events/Show.jsx': `import axios from 'axios';

export default function Show({ event }) {
  const scan = () => axios.post(route('checkin', event.id));
  const raw = () => fetch('/api/events/1/check-in', { method: 'POST' });
  const back = () => route('events.index');
  const broken = () => route('events.missing');
  const vendor = () => route('sanctum.csrf-cookie');
  return null;
}
`,
  'web/resources/js/Pages/Orders/Index.vue': "<script setup>\nconst pay = () => form.post(route('orders.store'));\n</script>\n<template><div /></template>\n",
  'web/resources/views/about.blade.php': '<h1>About</h1>\n',
  'web/resources/views/reports/sales.blade.php': '<table></table>\n',
  'web/resources/views/emails/receipt.blade.php': '<p>Thanks</p>\n',
  // what IDE tools and the framework generate: they redeclare real classes and can hold resolved secrets
  'web/_ide_helper.php': php(`namespace Illuminate\\Support\\Facades {
    class DB { public static function table($t) { return null; } }
    class Http { public static function timeout($s) { return null; } }
}
namespace {
    class DB extends \\Illuminate\\Support\\Facades\\DB {}
}`),
  'web/_ide_helper_models.php': inNamespace('App\\Models', [], 'class Event extends \\Eloquent {}\nclass Order extends \\Eloquent {}'),
  'web/bootstrap/cache/config.php': php("return ['key' => env('FROM_THE_CACHE')];"),
  'web/storage/framework/views/abc.php': php("$x = env('FROM_STORAGE');"),
  'web/vendor/acme/pkg/routes.php': php("Route::get('/from-vendor', 'X@y');"),

  'tool/composer.json': '{"require":{"stripe/stripe-php":"^16"}}',
  'tool/run.php': php(`$handle = curl_init('https://api.acme.io/v2/ping');
$token = getenv('API_TOKEN');
$region = $_ENV['REGION'] ?? 'za';
curl_exec($handle);`),
};

let system: SystemModel;
let root: string;
const log: string[] = [];

beforeAll(async () => {
  root = project(SHOP);
  system = await scan(root, log);
}, 120_000);

afterAll(() => made.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const name = (id: string) => {
  const node = system.nodes.find((n) => n.id === id);
  return node ? `${node.kind} ${node.name}` : id;
};
/** "kind | from | to" for every link of that kind, readably. */
const links = (kind: string) => system.links.filter((l) => l.kind === kind).map((l) => `${name(l.from)} > ${name(l.to)}`).sort();
const from = (source: string) =>
  system.links
    .filter((l) => name(l.from) === source)
    .map((l) => `${l.kind} ${name(l.to)}`)
    .sort();
const issues = (kind: string) => system.issues.filter((i) => i.kind === kind).map((i) => i.target).sort();
const named = (kind: string) => system.nodes.filter((n) => n.kind === kind).map((n) => n.name).sort();

describe('the library copy', () => {
  it('is what the sources build', async () => {
    const { buildPack } = (await import(pathToFileURL(path.join(ROOT, 'scripts', 'build-library.mjs')).href)) as { buildPack(name: string): Promise<string> };
    expect(await buildPack('php')).toBe(fs.readFileSync(BUILT, 'utf8').replace(/\r\n/g, '\n'));
  }, 60_000);

  it('passes the check every import goes through', () => {
    const { kits, problems } = readLibrary();
    expect(problems).toEqual([]);
    expect(kits.map((entry) => entry.kit.name)).toContain('php');
  });

  it('ran without an error', () => {
    const run = system.packs.find((p) => p.name === 'php')!;
    expect(run.error).toBeUndefined();
    expect(run.applied).toBe(true);
  });
});

describe('a model without $table', () => {
  it('gets the table Laravel would give its name', () => {
    const names = ['Order', 'OrderItem', 'Category', 'Person', 'Address', 'Status', 'Bus', 'Products', 'Payments', 'News', 'People'];
    expect(names.map(tableFor)).toEqual(['orders', 'order_items', 'categories', 'people', 'addresses', 'statuses', 'buses', 'products', 'payments', 'news', 'people']);
  });
});

describe('a Laravel app', () => {
  it('has one app per composer.json folder', () => {
    expect(system.nodes.filter((n) => n.kind === 'app').map((n) => `${n.id} ${n.name}`).sort()).toEqual(['code:app:tool tool', 'code:app:web shop-web']);
  });

  it('lists every route with its full path', () => {
    expect(named('endpoint')).toEqual(
      [
        'GET /',
        'GET /about',
        'GET /admin/reports',
        'GET /dynamic',
        'GET /events',
        'GET /events/{event}',
        'POST /events',
        'GET /ghost',
        'GET /gone',
        'GET /old',
        'GET /orders',
        'POST /orders',
        'PUT /orders/{order}',
        'GET /search/{term?}',
        'POST /search/{term?}',
        'POST /api/events/{event}/check-in',
      ].sort(),
    );
    const reports = system.nodes.find((n) => n.name === 'GET /admin/reports')!;
    expect(reports.attrs).toMatchObject({ route: 'admin.reports', middleware: ['auth', 'verified'] });
    expect(reports.parent).toBe('code:app:web');
  });

  it('follows a handler into the classes it calls', () => {
    expect(from('endpoint POST /api/events/{event}/check-in')).toEqual(
      ['emits function App\\Listeners\\CountScan'.replace('App\\Listeners\\', ''), 'reads object events', 'reads object event_tickets', 'writes object event_tickets'].sort(),
    );
    expect(from('endpoint GET /events/{event}')).toEqual(['http external geo.acme.io', 'reads object events', 'reads object event_tickets', 'renders screen Events/Show'].sort());
  });

  it('reads writes, pivot tables and query builder tables', () => {
    expect(from('endpoint POST /events')).toEqual(['writes object event_user', 'writes object events']);
    expect(from('endpoint GET /admin/reports')).toEqual(['reads object order_lines', 'reads object orders', 'renders screen reports.sales']);
    expect(from('endpoint PUT /orders/{order}')).toEqual(['reads object orders', 'writes object orders']);
  });

  it('turns jobs, listeners, mail and commands into functions with their own effects', () => {
    expect(named('function')).toEqual(['CountScan', 'PruneCarts', 'Receipt', 'SendReceipt', 'carts:count', 'orders:expire']);
    expect(from('endpoint POST /orders')).toContain('emits function SendReceipt');
    expect(from('function SendReceipt')).toEqual(['emits function Receipt', 'http external Resend']);
    expect(from('function CountScan')).toEqual(['writes object scan_totals']);
    expect(from('function orders:expire')).toEqual(['writes object orders']);
    expect(from('function carts:count')).toEqual(['reads object carts']);
  });

  it('puts the schedule on the schedule', () => {
    const triggers = system.links.filter((l) => l.kind === 'triggers').map((l) => [name(l.to), l.attrs?.schedule]);
    expect(triggers.sort()).toEqual([
      ['function PruneCarts', '30 2 * * *'],
      ['function carts:count', '0 * * * *'],
      ['function orders:expire', ['*/5 * * * *', '0 8 * * 1']],
    ]);
  });

  it('knows the services its packages are for', () => {
    expect(from('app shop-web').filter((l) => l.startsWith('uses external'))).toEqual(['uses external Resend', 'uses external Stripe']);
  });

  it('links the front end to the routes it names or calls', () => {
    const show = from('screen Events/Show');
    expect(show).toContain('http endpoint POST /api/events/{event}/check-in');
    expect(show).toContain('navigates endpoint GET /events');
    expect(from('screen Events/Index')).toContain('navigates endpoint GET /events/{event}');
    expect(from('screen Orders/Index')).toContain('http endpoint POST /orders');
  });

  it('reports only the links that are broken for certain', () => {
    expect(issues('php/unknown-route')).toEqual(['events.missing', 'nowhere.at.all']);
    expect(issues('php/missing-handler')).toEqual(['App\\Http\\Controllers\\EventController@vanished', 'App\\Http\\Controllers\\GhostController']);
    expect(issues('php/unknown-page')).toEqual(['Orders/Nope']);
  });

  it('leaves vendor out and keeps the good files beside a broken one', () => {
    expect(named('endpoint')).not.toContain('GET /from-vendor');
    expect(log.some((line) => line.includes('syntax errors in web/app/Broken.php'))).toBe(true);
  });

  it('gives every link a file and a line', () => {
    for (const link of system.links) expect(link.evidence[0]!.line).toBeGreaterThan(0);
  });
});

describe('a PHP project without Laravel', () => {
  it('shows its app, the services it calls and no routes', () => {
    expect(from('app tool')).toEqual(['http external api.acme.io', 'uses external Stripe']);
  });

  it('counts the settings it reads, and a default value is not missing', () => {
    expect(issues('env/undeclared')).toEqual(['API_TOKEN', 'WEBHOOK_SECRET']);
  });

  it('scans alone, with no JavaScript and no env example', async () => {
    const alone = await scan(project({ 'index.php': "<?php\n$key = getenv('ONLY_KEY');\n" }));
    expect(alone.packs.find((p) => p.name === 'php')!.error).toBeUndefined();
    expect(alone.issues.map((i) => `${i.kind} ${i.target}`)).toEqual(['env/undeclared ONLY_KEY']);
  });

  it('gives the same result twice', async () => {
    const again = await scan(root);
    expect({ nodes: again.nodes, links: again.links, issues: again.issues }).toEqual({ nodes: system.nodes, links: system.links, issues: system.issues });
  });
});

describe('a client made by one method and an address returned by another', () => {
  it('still names the service called, every time', async () => {
    const found = await scan(
      project({
        'composer.json': '{"require":{"laravel/framework":"^12"},"autoload":{"psr-4":{"App\\\\":"app/"}}}',
        'routes/web.php': php(`use App\\Services\\Push;
use Illuminate\\Support\\Facades\\Route;

Route::post('/push', [Push::class, 'send']);
Route::post('/again', [Push::class, 'twice']);
Route::post('/either', [Push::class, 'either']);`),
        'app/Services/Push.php': inNamespace(
          'App\\Services',
          ['Illuminate\\Http\\Client\\PendingRequest', 'Illuminate\\Support\\Facades\\Http'],
          `class Push
{
    private const HOST = 'https://status.acme.io';

    public function send(array $messages)
    {
        return $this->client()->post($this->sendUrl(), $messages);
    }

    public function twice()
    {
        $this->client()->get($this->sendUrl());
        $this->client()->get(self::statusUrl());
    }

    public function either(bool $first)
    {
        $this->client()->get($this->pick($first));
    }

    private function client(): PendingRequest
    {
        $client = Http::acceptJson();

        if (config('services.push.token')) {
            return $client->withToken(config('services.push.token'));
        }

        return $client;
    }

    private function sendUrl(): string
    {
        return 'https://push.acme.io/v2/send';
    }

    private static function statusUrl(): string
    {
        return self::HOST.'/health';
    }

    // two answers: which one is not knowable, so neither is named
    private function pick(bool $first): string
    {
        if ($first) {
            return 'https://one.acme.io';
        }

        return 'https://two.acme.io';
    }
}`,
        ),
      }),
      [],
    );
    const node = (id: string) => found.nodes.find((n) => n.id === id)?.name ?? id;
    const called = found.links
      .filter((l) => l.kind === 'http')
      .map((l) => `${node(l.from)} > ${node(l.to)}`)
      .sort();
    expect(called).toEqual(['POST /again > push.acme.io', 'POST /again > status.acme.io', 'POST /push > push.acme.io']);
  }, 120_000);
});

describe('the Expo push packages', () => {
  it('are the Expo Push service an app calls', async () => {
    const system = await scan(project({ 'composer.json': '{"require":{"ctwillie/expo-server-sdk-php":"^1"}}', 'push.php': '<?php\n' }));
    const names = new Map(system.nodes.map((n) => [n.id, n.name]));
    expect(system.links.filter((l) => l.kind === 'uses').map((l) => names.get(l.to))).toEqual(['Expo Push']);
  });
});

describe('code the reader cannot be sure of', () => {
  const app = (files: Record<string, string>) =>
    project({
      'composer.json': '{"require":{"laravel/framework":"^12","laravel/ui":"^4","livewire/volt":"^1"},"autoload":{"psr-4":{"App\\\\":"app/"}}}',
      'app/Http/Controllers/Controller.php': inNamespace('App\\Http\\Controllers', [], 'abstract class Controller {}'),
      ...files,
    });
  const routes = (body: string) => php(`use Illuminate\\Support\\Facades\\Route;\n\n${body}`);
  const found = (system: SystemModel, kind: string) => system.issues.filter((i) => i.kind === kind).map((i) => i.target);
  const calls = (system: SystemModel) => {
    const names = new Map(system.nodes.map((n) => [n.id, n.name]));
    return system.links.filter((l) => l.kind === 'http').map((l) => `${names.get(l.from) ?? l.from} > ${names.get(l.to) ?? l.to}`).sort();
  };

  it('reads a property that is written from itself, or from one that reads it back', async () => {
    const system = await scan(
      app({
        'routes/web.php': routes("Route::get('/a', [\\App\\Http\\Controllers\\AController::class, 'show']);"),
        'app/Services/Options.php': inNamespace(
          'App\\Services',
          ['Illuminate\\Support\\Facades\\Http'],
          `class Options
{
    protected $options = [];
    protected $first;
    protected $second;

    public function __construct(array $options = [])
    {
        $this->options = array_merge($this->options, $options);
        $this->first = $this->second . '/a';
        $this->second = $this->first . '/b';
    }

    public function send(): void
    {
        $this->options->save();
        $this->first->save();
        Http::post('https://push.acme.io/send');
    }
}`,
        ),
        'app/Http/Controllers/AController.php': controller('AController', ['App\\Services\\Options'], '    public function show(Options $options) { $options->send(); }'),
      }),
    );
    expect(system.packs.find((p) => p.name === 'php')!.error).toBeUndefined();
    expect(calls(system)).toContain('GET /a > push.acme.io');
  }, 60_000);

  it('drops only the handler it cannot read, and says which', async () => {
    const log: string[] = [];
    const system = await scan(
      app({
        'routes/web.php': routes("use App\\Http\\Controllers\\AController;\n\nRoute::get('/deep', [AController::class, 'deep']);\nRoute::get('/fine', [AController::class, 'fine']);"),
        'app/Http/Controllers/AController.php': controller(
          'AController',
          ['Illuminate\\Support\\Facades\\Http'],
          `    public function deep() { return Http::get(${Array.from({ length: 5000 }, () => "'a'").join(' . ')}); }\n    public function fine() { Http::post('https://push.acme.io/send'); }`,
        ),
      }),
      log,
    );
    expect(system.packs.find((p) => p.name === 'php')!.error).toBeUndefined();
    expect(calls(system)).toContain('GET /fine > push.acme.io');
    expect(log.some((line) => line.includes('could not read') && line.includes('AController.php'))).toBe(true);
  }, 60_000);

  it('does not report a method missing from a file with a syntax error', async () => {
    const system = await scan(
      app({
        'routes/web.php': routes("Route::get('/bad', [\\App\\Http\\Controllers\\BadController::class, 'show']);"),
        'app/Http/Controllers/BadController.php': controller('BadController', [], '    public function before() { if (true) {\n    }\n\n    public function show() { return 1; }'),
      }),
    );
    expect(found(system, 'php/missing-handler')).toEqual([]);
  }, 60_000);

  it('does not report an action a trait of a trait brings from outside the project', async () => {
    const system = await scan(
      app({
        'routes/web.php': routes("Route::get('/login', [\\App\\Http\\Controllers\\LoginController::class, 'showLoginForm']);"),
        'app/Concerns/LogsIn.php': inNamespace('App\\Concerns', ['Illuminate\\Foundation\\Auth\\AuthenticatesUsers'], 'trait LogsIn { use AuthenticatesUsers; }'),
        'app/Http/Controllers/LoginController.php': controller('LoginController', ['App\\Concerns\\LogsIn'], '    use LogsIn;'),
      }),
    );
    expect(found(system, 'php/missing-handler')).toEqual([]);
  }, 60_000);

  it('knows the name of a route registered by Volt, Livewire or a macro', async () => {
    const system = await scan(
      app({
        'routes/web.php': routes(
          `use Livewire\\Volt\\Volt;

Volt::route('settings/profile', 'settings.profile')->name('settings.profile');
Route::livewire('/dash', 'dash')->name('dashboard');
Route::webhookThing('/hook')->name('hooks.in');
Route::get('/go', [\\App\\Http\\Controllers\\GoController::class, 'go']);`,
        ),
        'app/Http/Controllers/GoController.php': controller(
          'GoController',
          [],
          "    public function go() {\n        redirect()->route('settings.profile');\n        to_route('dashboard');\n        route('hooks.in');\n        route('nowhere.at.all');\n    }",
        ),
      }),
    );
    expect(found(system, 'php/unknown-route')).toEqual(['nowhere.at.all']);
  }, 60_000);
});

describe('a Laravel app that cannot be read', () => {
  it('does not take the app beside it off the map', async () => {
    const composer = '{"require":{"laravel/framework":"^12"},"autoload":{"psr-4":{"App\\\\":"app/"}}}';
    const deep = Array.from({ length: 5000 }, () => "'a'").join(' . ');
    const log: string[] = [];
    const system = await scan(
      project({
        'bad/composer.json': composer,
        'bad/routes/web.php': php(`use Illuminate\\Support\\Facades\\Route;\n\nRoute::get(${deep}, fn () => 1);`),
        'good/composer.json': composer,
        'good/routes/web.php': php("use Illuminate\\Support\\Facades\\Route;\n\nRoute::get('/fine', fn () => 1);"),
      }),
      log,
    );
    expect(system.packs.find((p) => p.name === 'php')!.error).toBeUndefined();
    expect(system.nodes.filter((n) => n.kind === 'endpoint').map((n) => n.name)).toContain('GET /fine');
    expect(log.some((line) => line.includes('could not read') && line.includes('bad'))).toBe(true);
  }, 60_000);
});
