---
title: "取消：为什么点了返回，代码还在跑"
description: "cancel() 不是命令，是请求。讲清取消信号怎么往下传、为什么 catch (e: Exception) 会把取消吃掉、以及 finally 里的清理为什么必须用 NonCancellable。全文附实测数据。"
pubDate: 2026-12-10
category: Kotlin
tags: ['Kotlin', '协程', '取消', 'CancellationException', 'Job', 'NonCancellable']
series: Kotlin 协程大白话
---

上一篇讲完 `launch`、`async`、`run` 怎么选，我们已经能让协程跑起来了。

接下来是所有协程代码里最容易翻车的一环：**怎么让它停下来。**

先说一个几乎每个写协程的人都遇到过的现象：

> 用户点了返回键，页面早关了，接口请求还在跑；重试的时候又来一遍。

或者这个：

> `job.cancel()` 调用了，`finally` 也进了，但连接池里的连接数就是降不下来。

你大概会以为这是"协程取消没生效"。但真实原因通常反过来——**取消生效了，而且比你想的还早生效**；出问题的是别的东西。

这篇讲清三件事：

1. `cancel()` 到底做了什么（它比你以为的"弱"）
2. 为什么 `catch (e: Exception)` 会把取消信号吃掉
3. 取消之后，资源为什么没释放

全文结论都有实测支撑，代码可以直接复制跑。

## 一、取消是"请求"，不是"命令"

先把最反直觉的一条放前面。

你可能以为 `cancel()` 像 `Thread.stop()`——一按下去，代码立刻停在原地。

不是。它更像**递辞呈**：辞呈递上去了，人还在岗位上把手上的活干完，到了下一个能喘气的点才走。

```kotlin title="CancelIsRequest.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    val job = launch(Dispatchers.Default) {
        var sum = 0L
        for (i in 1..1_000_000_000L) { sum += i }   // 纯计算，全程没有挂起点
        println("计算跑完了，cancel 没能拦住它")
    }

    delay(100)                        // 让协程跑起来
    job.cancel()                      // 递辞呈
    println("cancel() 立刻返回")
    println("isCancelled=${job.isCancelled} isCompleted=${job.isCompleted}")

    job.join()
    println("协程这才真正结束")
}
```

实测输出：

```text
cancel() 立刻返回
isCancelled=true isCompleted=false
计算跑完了，cancel 没能拦住它
协程这才真正结束
```

（本文所有毫秒数都是同一台机器上的实测参考值，不同机器会有出入；**布尔值和迭代次数是确定的**。）

三件事同时发生了：

- **`cancel()` 几乎零成本地返回了**（实测 0~1ms）——它只是往 Job 上盖了个章
- **`isCancelled` 已经是 `true`**——请求收到了
- **但 `isCompleted` 还是 `false`**——人还在干活

所以 `isCancelled == true` **不代表"代码停了"**，只代表"停止的请求已经发出去了"。

### 协程在哪儿"看一眼"辞呈

答案：**挂起点**。

`suspend` 函数——包括 `delay()`、网络请求、文件读写——每到一处挂起点，协程就会检查一下"我是不是该走了"。

这就是为什么 `delay(1000)` 能被取消，而 `Thread.sleep(1000)` 不能（后面会讲）。

顺便说清一个常见误解：**`cancel()` 的返回类型是 `Unit`，不是 `Boolean`**。它不告诉你"取消成功没有"，只告诉你"请求发出去了"。

## 二、取消怎么传到子协程

结构化并发让协程长成一棵树。取消是自顶向下传的：

```kotlin title="CancelTree.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    var child = false
    var grandChild = false

    val job = launch {
        launch {                       // 子
            launch {                   // 孙
                delay(1000)
                grandChild = true
            }
            delay(1000)
            child = true
        }
        delay(1000)
    }

    delay(50)
    job.cancelAndJoin()
    println("子=$child 孙=$grandChild")
}
```

输出 `子=false 孙=false`——取消父，子、孙全停。

注意方向：**取消向下传，失败向上传**。子协程失败会取消父和兄弟，这是上一篇讲过的异常传播。

## 三、最大的坑：`catch (e: Exception)` 把取消吃了

上面那些还算"预期行为"。真正让人 debug 到崩溃的是这一条：

**取消是以异常的形式传播的，而取消异常的继承链上，有 `Exception`。**

```text
CancellationException
  └─ IllegalStateException
       └─ RuntimeException
            └─ Exception
                 └─ Throwable
```

（实测自 JVM：`kotlinx.coroutines.CancellationException` 是 `java.util.concurrent.CancellationException` 的别名。）

这意味着下面这段代码会把取消信号一起吃掉：

```kotlin title="SwallowCancel.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    var reached = false
    val job = launch {
        try {
            delay(1000)
        } catch (e: Exception) {      // ❌ 取消异常也被捕获了
            println("捕获到: ${e::class.simpleName}")
            reached = true
            // 没有重新抛出 → 取消信号被吞掉
        }
        println("这一行照样执行了，取消没拦住业务逻辑")
    }

    delay(30)
    job.cancelAndJoin()
    println("reached=$reached isCancelled=${job.isCancelled}")
}
```

实测输出：

```text
捕获到: JobCancellationException
这一行照样执行了，取消没拦住业务逻辑
reached=true isCancelled=true
```

看最后一行——**`reached=true`**，业务代码跑完了；**`isCancelled=true`**，Job 其实早就被取消了。

这就是最诡异的那个线上现象：你以为请求被取消了，其实它把业务逻辑跑完了。如果你在 catch 里顺手做了点别的（比如上报错误），你还会收到一条**假的错误上报**。

### 正确写法：把取消放最前面，原样抛出去

```kotlin title="RethrowCancel.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    var reached = false
    val job = launch {
        try {
            delay(1000)
        } catch (e: CancellationException) {   // ✅ 取消放最前面
            println("捕获到取消，重抛: ${e::class.simpleName}")
            throw e                            // ✅ 原样抛出去
        } catch (e: Exception) {
            println("业务异常: ${e.message}")
        }
        reached = true
    }

    delay(30)
    job.cancelAndJoin()
    println("reached=$reached")
}
```

输出 `reached=false`——业务代码没有继续跑。

### 嫌两行 catch 太啰嗦？用 ensureActive()

```kotlin
try {
    doWork()
} catch (e: Exception) {
    currentCoroutineContext().ensureActive()   // 已取消就抛 CancellationException
    Log.e("TAG", "出错了", e)
}
```

`ensureActive()` 的作用是：协程已被取消 → 抛 `CancellationException`；没被取消 → 什么都不做。一个 catch 块就同时处理了"业务异常"和"取消信号"。

但要清楚它只是省事的写法：`catch (e: Exception)` 本身还是**先吞掉**了取消信号，再靠 `ensureActive()` 补一刀。**能重抛就别用 ensureActive。**

## 四、取消了，资源却没释放

第二个高频现场：连接池的连接数降不下来。

原因在 `finally`：

> 协程被取消后已经处于"取消中"状态，此时 `finally` 块里的**第一个挂起点**会立刻抛 `CancellationException`，后面的清理代码一行都跑不到。

```kotlin title="FinallyCleanup.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    var released = false
    val job = launch {
        try {
            delay(1000)
        } finally {
            delay(50)                  // 挂起清理
            released = true
            println("清理完成")
        }
    }

    delay(30)
    job.cancelAndJoin()
    println("released=$released")
}
```

输出 `released=false`——清理根本没发生，`println("清理完成")` 也没打出来。

解法是 `withContext(NonCancellable)`，意思是"这段不受取消影响，你把工位收拾完再走"：

```kotlin title="NonCancellableCleanup.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    var released = false
    val job = launch {
        try {
            delay(1000)
        } finally {
            withContext(NonCancellable) {
                delay(50)
                released = true
                println("清理完成")
            }
        }
    }

    delay(30)
    job.cancelAndJoin()
    println("released=$released")
}
```

输出 `released=true`。

`NonCancellable` **只应该出现在必须执行完的收尾逻辑里**——关连接、提交本地缓存、删临时文件。用在业务逻辑上就是在破坏取消语义。

## 五、两种"怎么都停不下来"

上面两种是"该停的没停"。接下来是"停不下来也很正常"的两类。

### 1. 阻塞调用：手上焊着铁件，腾不出手看辞呈

```kotlin title="BlockingCall.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    val job = launch(Dispatchers.Default) {
        try {
            Thread.sleep(500)          // 阻塞，没有挂起点
        } finally {
            println("阻塞结束")
        }
    }

    delay(50)
    val t0 = System.currentTimeMillis()
    job.cancel()
    println("cancel 后 isCancelled=${job.isCancelled} isCompleted=${job.isCompleted}")
    job.join()
    println("join 总耗时 ${System.currentTimeMillis() - t0}ms")
}
```

实测输出：

```text
cancel 后 isCancelled=true isCompleted=false
阻塞结束
join 总耗时 446ms
```

`cancel()` 早就返回了，`isCancelled` 也已经是 `true`，但那个 `Thread.sleep(500)` **跑满了才结束**——这 400 多毫秒里，协程完全不知道自己要走了。

解法是 `runInterruptible`，它会在阻塞期间持续检查取消状态：

```kotlin title="RunInterruptible.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    val job = launch(Dispatchers.IO) {
        try {
            runInterruptible { Thread.sleep(500) }
        } catch (e: CancellationException) {
            println("被中断: ${e::class.simpleName}")
        }
    }

    delay(50)
    val t0 = System.currentTimeMillis()
    job.cancelAndJoin()
    println("join 总耗时 ${System.currentTimeMillis() - t0}ms")
}
```

输出 `被中断: JobCancellationException`，`join 总耗时 32ms`——对照上面的 446ms，差了十几倍。

代价：它占用一个线程，而且只适合放在 `Dispatchers.IO` 上（本来就是阻塞调用，别去抢 CPU 池）。

### 2. CPU 密集任务：一口气干一整天的活

```kotlin title="CpuBound.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    // 场景一：不检查状态
    var iterations = 0L
    val t0 = System.currentTimeMillis()
    val job = launch(Dispatchers.Default) {
        var sum = 0L
        for (i in 1..1_000_000_000L) { sum += i; iterations++ }
    }
    delay(100)
    job.cancel()
    job.join()
    println("没检查 isActive：结束于 ${System.currentTimeMillis() - t0}ms，跑了 $iterations 次")

    // 场景二：检查状态
    var iterations2 = 0L
    val t1 = System.currentTimeMillis()
    val job2 = launch(Dispatchers.Default) {
        var sum = 0L
        while (currentCoroutineContext().isActive) { sum += 1; iterations2++ }
    }
    delay(100)
    job2.cancelAndJoin()
    println("检查了 isActive：结束于 ${System.currentTimeMillis() - t1}ms，跑了 $iterations2 次")
}
```

实测对比（同一台机器）：

```text
没检查 isActive：结束于 255ms，跑了 1000000000 次
检查了 isActive：结束于 105ms，跑了 94145355 次
```

**同样的活，一个跑满 10 亿次，另一个九千多万次就退出了。**

（第二个数字每次跑都不一样，取决于机器多快；但**第一个一定是 10 亿次整**——这才是关键：不检查状态，一次都不会少跑。）

这就是"取消是协作式"的真正含义：CPU 密集任务必须自己给一个检查点。循环里加一行 `currentCoroutineContext().isActive`（或 `ensureActive()`）就够了。

## 六、cancel() 和 cancelAndJoin() 差在哪

```kotlin title="CancelVsCancelAndJoin.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    val job = launch {
        try {
            delay(100)
        } finally {
            delay(100)          // 清理还没来得及做就被打断了
        }
    }

    delay(20)
    val t0 = System.currentTimeMillis()
    job.cancel()
    println("cancel() 返回，耗时 ${System.currentTimeMillis() - t0}ms，isCompleted=${job.isCompleted}")

    job.join()
    println("join 返回，总耗时 ${System.currentTimeMillis() - t0}ms")
}
```

实测输出：

```text
cancel() 返回，耗时 1ms，isCompleted=false
join 返回，总耗时 2ms
```

（`finally` 里那个 `delay(100)` 还没来得及执行就被打断了，所以总耗时是毫秒级。）

- **`cancel()`**：只是发请求，**不等**
- **`cancelAndJoin()`**：发请求 + 等到协程真正结束

需要"确保它已经停了"（比如要等它释放完资源再退出）就用 `cancelAndJoin()`。

顺便：**超时是取消的一种**。`withTimeout` 就是"到点自动递一次辞呈"：

```kotlin title="WithTimeout.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    val t0 = System.currentTimeMillis()
    try {
        withTimeout(200) {
            delay(5000)
        }
    } catch (e: TimeoutCancellationException) {
        println("捕获: ${e::class.simpleName}，耗时 ${System.currentTimeMillis() - t0}ms")
    }
}
```

输出 `捕获: TimeoutCancellationException，耗时 257ms`。

`TimeoutCancellationException` 是 `CancellationException` 的子类，所以前面那个「先捕获 `CancellationException` 再捕获 `Exception`」的顺序依然适用。

## 七、速查表

| API | 作用 |
| --- | --- |
| `job.cancel()` | 请求取消，不等待 |
| `job.cancelAndJoin()` | 请求取消并等到真正结束 |
| `job.isActive` | 是否还在运行（循环里检查用） |
| `currentCoroutineContext().isActive` | 同上，在没有 `Job` 引用的地方用 |
| `currentCoroutineContext().ensureActive()` | 已取消则抛 `CancellationException` |
| `withContext(NonCancellable)` | 让收尾逻辑屏蔽取消信号 |
| `runInterruptible { }` | 让阻塞调用可被中断 |
| `withTimeout(ms)` | 超时 = 到点发一次取消 |

## 八、写在最后

三条，记住就够：

1. **取消是请求，不是命令。** 代码只会在挂起点停下来，正在跑的那段拦不住（实测 10 亿次迭代照跑完）。`isCancelled == true` ≠ "已经停了"。
2. **取消以异常形式传播，而它是 `Exception` 的子类。** `catch (e: Exception)` 会把它吃掉——把 `CancellationException` 放最前面，原样重抛。
3. **取消必须配清理，而清理要跑在 `NonCancellable` 里。** 否则 `finally` 里的挂起调用一进去就被打断，资源永远不释放。

把这三条落到代码里，"取消不掉"就从偶发诡异问题变成了可预测的生命周期管理。

顺带说一句：上面所有结论都能用 `kotlinx-coroutines-test` 做成**确定性测试**——`runTest` + `advanceTimeBy()` 驱动虚拟时钟，不用真的等那么久。给取消逻辑写测试，最少断言两件事：**取消后副作用不再发生**，以及**取消后资源确实被释放**。

---

下一篇讲**异常处理**：`CoroutineExceptionHandler` 为什么大多数时候压根不起作用、异常和取消该怎么分清、以及什么时候用 `Result` 包装比抛异常更合适。
