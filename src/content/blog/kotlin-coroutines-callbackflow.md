---
title: "callbackFlow：把只会回调的老 SDK 拖进协程"
description: "老 SDK 只给你一个 callback，协程要用它就得包一层。讲清 callbackFlow 的三段式结构、awaitClose 到底在防什么、冷流语义带来的重复注册问题，以及一份能直接抄的模板。"
pubDate: 2026-12-20T18:00:00
category: Kotlin
tags: ['Kotlin', '协程', 'callbackFlow', 'awaitClose', 'Flow']
series: Kotlin 协程大白话
---

项目里总有一些这样的库：

```kotlin title="LegacySdk.kt"
// 一个只会用回调的老 SDK
class LocationSdk {
    fun start(callback: (Location) -> Unit) { /* ... */ }
    fun stop() { /* ... */ }
}
```

它不知道什么叫挂起函数，也不提供 `Flow`。但你新写的代码想用协程。

`callbackFlow` 就是干这个的：**把"会回调很多次"的 API 变成"能 collect 的流"。**

它的写法很短，但坑不少。这篇一个一个说。

## 三段式结构

```kotlin title="BasicCallbackFlow.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*

fun locationFlow(): Flow<Location> = callbackFlow {
    val sdk = LocationSdk()
    sdk.start { location -> trySend(location) }   // ① 注册
    awaitClose { sdk.stop() }                     // ② 注销
}                                                  // ③ 结束
```

三段的意思：

- **①** 订阅老 SDK 的回调。每来一个数据，用 `trySend` 把它塞进流里。
- **②** `awaitClose` 挂起在这里，等着流被取消。**流一被取消，这个块里的代码就继续执行**，所以这里是做清理的地方——把回调注销掉。
- **③** 块结束，流也就结束了。

关键是理解 `awaitClose` 的位置：它是一个**挂起点**。协程跑到这里就停住，什么也不做，一直等到有人取消这个流。

流被取消时，`awaitClose` 块执行，SDK 被注销，协程结束。

```kotlin title="AwaitCloseInAction.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*

class Sdk {
    var listenerCount = 0
    private var worker: Thread? = null

    fun start(cb: (Int) -> Unit) {
        listenerCount++
        println("  [SDK] 注册监听器，当前数量=$listenerCount")
        worker = Thread {
            var v = 0
            try {
                while (listenerCount > 0) { cb(v++); Thread.sleep(20) }
            } catch (_: InterruptedException) { }
        }.also { it.isDaemon = true; it.start() }
    }

    fun stop() {
        listenerCount--
        worker?.interrupt()
        worker = null
        println("  [SDK] 注销监听器，当前数量=$listenerCount")
    }
}

fun main() = runBlocking {
    val sdk = Sdk()
    callbackFlow {
        sdk.start { v -> trySend(v) }
        awaitClose { sdk.stop() }
    }.take(3).collect { println("收到 $it") }

    println("结束后 SDK 监听器数量 = ${sdk.listenerCount}")
}
```

输出：

```text
  [SDK] 注册监听器，当前数量=1
收到 0
收到 1
收到 2
  [SDK] 注销监听器，当前数量=0
结束后 SDK 监听器数量 = 0
```

`take(3)` 拿够三个值就结束了整个流，`awaitClose` 于是执行，回调注销干净。

## 不写 awaitClose 会怎样

先说结论：**kotlinx-coroutines 会主动报错，不会让你悄无声息地泄漏。**

```kotlin title="MissingAwaitClose.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

class Sdk {
    var listenerCount = 0
    fun start(cb: (Int) -> Unit) { listenerCount++; println("  [SDK] 注册，当前=$listenerCount") }
    fun stop() { listenerCount--; println("  [SDK] 注销，当前=$listenerCount") }
}

fun main() = runBlocking {
    val sdk = Sdk()
    try {
        callbackFlow {
            sdk.start { v -> trySend(v) }
            // 忘了写 awaitClose { sdk.stop() }
        }.take(3).collect { println("收到 $it") }
    } catch (e: IllegalStateException) {
        println("库主动抛了异常：${e.message?.lines()?.first()}")
    }
    delay(100)
    println("SDK 监听器数量 = ${sdk.listenerCount}   ← 回调还是泄漏了")
}
```

输出：

```text
  [SDK] 注册，当前=1
库主动抛了异常：'awaitClose { yourCallbackOrListener.cancel() }' should be used in the end of callbackFlow block.
SDK 监听器数量 = 1   ← 回调还是泄漏了
```

这个报错是库在 `callbackFlow` 块**正常返回**时检查出来的：块都结束了你还没说怎么清理，那肯定是有问题。

但注意最后一行——**异常是抛出来了，回调却已经注册上了**。库能告诉你"你写漏了"，但它没法替你把回调注销掉，因为只有你知道该怎么注销。

所以 `awaitClose` 还是要老老实实写。

## 冷流语义：每个收集者都会注册一次

`callbackFlow` 造出来的还是冷流。上一篇说过冷流的意思——**collect 一次，跑一遍**。

这意味着：如果有两个地方都在 collect 这个流，**老 SDK 会被注册两次**。

```kotlin title="DoubleRegister.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*

class Sdk {
    var listenerCount = 0
    fun start(cb: (Int) -> Unit) { listenerCount++; println("  [SDK] 注册，当前=$listenerCount") }
    fun stop() { listenerCount--; println("  [SDK] 注销，当前=$listenerCount") }
}

fun main() = runBlocking {
    val sdk = Sdk()
    val flow = callbackFlow {
        sdk.start { v -> trySend(v) }
        awaitClose { sdk.stop() }
    }

    val job1 = launch { flow.collect { } }
    delay(100)
    println("第一个收集者注册后，监听器数量 = ${sdk.listenerCount}")

    val job2 = launch { flow.collect { } }
    delay(100)
    println("第二个收集者也来了，监听器数量 = ${sdk.listenerCount}")

    job1.cancel(); job2.cancel()
    delay(100)
    println("都取消后，监听器数量 = ${sdk.listenerCount}")
}
```

输出：

```text
  [SDK] 注册，当前=1
第一个收集者注册后，监听器数量 = 1
  [SDK] 注册，当前=2
第二个收集者也来了，监听器数量 = 2
  [SDK] 注销，当前=1
  [SDK] 注销，当前=0
都取消后，监听器数量 = 0
```

两个收集者，两次注册。

多数 SDK 都能接受重复注册（内部是个 List），问题不大。但**有些 SDK 只允许一个监听器**，第二次注册要么覆盖第一个、要么直接抛异常。

### 这种情况下用 shareIn 共享一份

```kotlin title="SharedCallbackFlow.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*

class Sdk {
    var listenerCount = 0
    fun start(cb: (Int) -> Unit) { listenerCount++; println("  [SDK] 注册，当前=$listenerCount") }
    fun stop() { listenerCount--; println("  [SDK] 注销，当前=$listenerCount") }
}

fun main() = runBlocking {
    val sdk = Sdk()
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val shared = callbackFlow {
        sdk.start { v -> trySend(v) }
        awaitClose { sdk.stop() }
    }.shareIn(scope, SharingStarted.Eagerly, replay = 1)

    delay(100)
    println("shareIn 之后，监听器数量 = ${sdk.listenerCount}")

    val j1 = launch { shared.collect { } }
    val j2 = launch { shared.collect { } }
    delay(100)
    println("两个收集者都在，监听器数量 = ${sdk.listenerCount}")

    j1.cancel(); j2.cancel()
    delay(100)
    println("收集者都取消后，监听器数量 = ${sdk.listenerCount}   ← shareIn 的上游还活着")

    scope.cancel()
    delay(200)
    println("scope 也取消后，监听器数量 = ${sdk.listenerCount}")
}
```

输出：

```text
  [SDK] 注册，当前=1
shareIn 之后，监听器数量 = 1
两个收集者都在，监听器数量 = 1
收集者都取消后，监听器数量 = 1   ← shareIn 的上游还活着
  [SDK] 注销，当前=0
scope 也取消后，监听器数量 = 0
```

只注册了一次。

但注意倒数第二行：**收集者都取消了，监听器还在。** 因为 `shareIn` 的上游协程归 `scope` 管，不归收集者管。想让它停下来，得取消 `scope`。

这就是 `shareIn` 的一个常被忽略的点——它引入了一个新的生命周期，你得明确它的归属。

## trySend 的返回值不能忽略

`trySend` 返回一个 `ChannelResult`。成功是 `true`，失败是 `false`。

失败意味着**这条数据丢了**。

```kotlin title="TrySendResult.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel

fun main() = runBlocking {
    val channel = Channel<Int>(capacity = 1)

    println("第一次 trySend: ${channel.trySend(1).isSuccess}")
    println("第二次 trySend: ${channel.trySend(2).isSuccess}   ← 缓冲满了")
    channel.receive()
    println("取走一个再 trySend: ${channel.trySend(3).isSuccess}")
}
```

输出：

```text
第一次 trySend: true
第二次 trySend: false   ← 缓冲满了
取走一个再 trySend: true
```

如果你的老 SDK 吐数据特别快，而下游处理得慢，`trySend` 失败是常事。

```kotlin title="LostEvents.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*
import java.util.concurrent.atomic.AtomicInteger

class Sdk {
    fun start(cb: (Int) -> Unit) {
        for (i in 0 until 100) cb(i)      // 老 SDK 一次性推 100 条
    }
    fun stop() { }
}

fun main() = runBlocking {
    val lost = AtomicInteger()
    callbackFlow {
        val sdk = Sdk()
        sdk.start { v ->
            if (!trySend(v).isSuccess) lost.incrementAndGet()   // 记住失败
        }
        awaitClose { sdk.stop() }
    }.take(10).collect {
        delay(20)           // 慢消费者
    }
    println("SDK 推了 100 条，处理了 10 个，丢了 ${lost.get()} 个")
}
```

输出：

```text
SDK 推了 100 条，处理了 10 个，丢了 35 个
```

推了 100 条，只处理了 10 个，**丢了 35 条**（这个数在 35、36 之间飘，取决于消费者有没有抢先抽走一个）。

丢的这些是缓冲满了之后 `trySend` 失败的：callbackFlow 的默认缓冲是 64，第 65 条开始就塞不进去了。

要不要处理这个失败，取决于业务：

- **最新值才重要**（比如位置、进度）——丢了就丢了，不用管
- **每一条都重要**（比如埋点、订单流水）——得用 `send`（挂起版，会等），或者给 `callbackFlow` 配更大的缓冲：

```kotlin
callbackFlow {
    sdk.start { v -> trySend(v) }
    awaitClose { sdk.stop() }
}.buffer(capacity = 64, onBufferOverflow = BufferOverflow.DROP_OLDEST)
```

`buffer` 的参数有点讲究，简单记：**`DROP_OLDEST` 丢最旧的（保最新），`DROP_LATEST` 丢最新的（保最旧），`SUSPEND` 挂起等空间。** 做位置追踪用 `DROP_OLDEST`，做流水用 `SUSPEND`。

## 回调来自别的线程没关系

很多老 SDK 的回调跑在自己的工作线程上。这件事在 `callbackFlow` 里是安全的：

```kotlin title="CallbackFromOtherThread.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*

class Sdk {
    fun start(cb: (Int) -> Unit) {
        Thread {
            Thread.sleep(50)
            cb(99)         // 在 SDK 自己的工作线程上回调
        }.also { it.isDaemon = true; it.start() }
    }
    fun stop() { }
}

fun main() = runBlocking {
    val sdk = Sdk()
    callbackFlow {
        sdk.start { v ->
            Thread { trySend(v) }.start()   // 再套一层，模拟跨线程
        }
        awaitClose { sdk.stop() }
    }.take(1).collect { println("收到了 $it") }
}
```

输出：

```text
收到了 99
```

`callbackFlow` 内部用 channel 传递，`trySend` 是线程安全的。跨线程发没问题。

但有一样东西是**不能**跨线程的：直接 `emit`。`emit` 有"上下文保持"的限制，跨线程会报 `Flow invariant is violated`。`trySend` 没有这个限制，因为它走的是 channel 而不是 Flow 的 emit 通道。

这也是为什么 `callbackFlow` 规定必须用 `trySend` 而不是 `emit`。

## 一份能直接抄的模板

```kotlin title="Template.kt"
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*

/**
 * 把只提供回调的老 SDK 包成 Flow。
 *
 * - register：注册回调
 * - onValue：收到数据，trySend 失败说明丢了
 * - unregister：一定要在 awaitClose 里调用
 */
fun <T> callbackApiFlow(
    register: ((T) -> Unit) -> Unit,
    unregister: () -> Unit,
    onValue: (T) -> Unit,
): Flow<T> = callbackFlow {
    register { value -> onValue(value) }
    awaitClose { unregister() }
}
```

用法：

```kotlin
val locations: Flow<Location> = callbackApiFlow(
    register = { cb -> locationSdk.start(cb) },
    unregister = { locationSdk.stop() },
    onValue = { location -> trySend(location) }
)
```

把"注册/注销"这两个容易忘的动作收进函数签名里，比每次手写 `callbackFlow` 更不容易漏。

---

最后串一下这篇的四个要点：

**`awaitClose` 一定要写。** 库会帮你报错，但回调已经泄漏了。

**冷流意味着每个收集者都注册一次。** SDK 只支持单监听器就用 `shareIn`，但记得给它一个明确的 scope。

**`trySend` 的返回值别扔。** 丢了多少心里要有数。

**跨线程用 `trySend` 没问题，但别用 `emit`。**

---

到这里，阶段三的 Flow 三篇（Flow、StateFlow/SharedFlow、callbackFlow）就齐了。下一篇是 `withContext` 之外更贴近实战的一环——协程和 Android 生命周期怎么配合，`viewModelScope`、`lifecycleScope` 到底该选哪个。
