---
title: "异常处理：谁该接住这个错"
description: "一个协程失败了，异常该由哪一层接住？讲清 CoroutineExceptionHandler 的真实边界、launch 与 coroutineScope 在异常传递上的区别，以及什么时候用 Result 包装更合适。"
pubDate: 2026-12-20T10:00:00
category: Kotlin
tags: ['Kotlin', '协程', '异常处理', 'CoroutineExceptionHandler', 'coroutineScope']
series: Kotlin 协程大白话
---

有个问题我被问过不止一次：

> 我给项目装了个全局异常处理器，为什么有些崩溃它收不到？

答案比"写法不对"具体得多——因为**异常在协程树里走的路线，和大多数人想的不一样**。

下面所有例子都跑在纯 JVM 上，依赖 `kotlinx-coroutines` 1.8.1。

## 处理器能收到哪些异常

先摆一个最常见的全局处理器：

```kotlin title="GlobalHandler.kt"
import kotlinx.coroutines.*

val handler = CoroutineExceptionHandler { _, e ->
    println("handler 收到: ${e::class.simpleName}: ${e.message}")
}

val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Default + handler)
```

然后做四组实验，每组只改一处。

```kotlin title="HandlerBoundary.kt"
import kotlinx.coroutines.*

private fun banner(s: String) { println(); println("========== $s ==========") }

fun main() = runBlocking {
    // ① 根协程直接失败
    banner("① 根协程直接失败")
    val h1 = CoroutineExceptionHandler { _, e -> println("   handler 收到: ${e.message}") }
    CoroutineScope(SupervisorJob() + Dispatchers.Default + h1)
        .launch { throw IllegalStateException("根协程的错") }
    delay(200)

    // ② 根协程的子协程失败
    banner("② 根协程的子协程失败")
    val h2 = CoroutineExceptionHandler { _, e -> println("   handler 收到: ${e.message}") }
    CoroutineScope(SupervisorJob() + Dispatchers.Default + h2)
        .launch {
            launch { throw IllegalStateException("子协程的错") }
            delay(500)
            println("   父协程跑到了后面")
        }
    delay(200)

    // ③ supervisorScope 里的子协程失败
    banner("③ supervisorScope 里的子协程失败")
    val h3 = CoroutineExceptionHandler { _, e -> println("   handler 收到: ${e.message}") }
    CoroutineScope(SupervisorJob() + Dispatchers.Default + h3)
        .launch {
            supervisorScope {
                launch { throw IllegalStateException("监管域里的错") }
            }
        }
    delay(200)

    // ④ 内层再挂一个 handler
    banner("④ 内外两层 handler")
    val outer = CoroutineExceptionHandler { _, e -> println("   外层收到: ${e.message}") }
    val inner = CoroutineExceptionHandler { _, e -> println("   内层收到: ${e.message}") }
    CoroutineScope(SupervisorJob() + Dispatchers.Default + outer)
        .launch(inner) {
            launch { throw IllegalStateException("谁的错") }
        }
    delay(200)
}
```

实测输出：

```text
========== ① 根协程直接失败 ==========
   handler 收到: 根协程的错

========== ② 根协程的子协程失败 ==========
   handler 收到: 子协程的错

========== ③ supervisorScope 里的子协程失败 ==========
   handler 收到: 监管域里的错

========== ④ 内外两层 handler ==========
   内层收到: 谁的错
```

四组里 handler 全都收到了。所以"handler 只对根协程生效"这个说法，**至少在效果上是不准确的**。

真实规则是这样：

> handler 处理的是**根协程**（`scope.launch` 直接创建的那个）最终失败的异常。
> 子协程的异常不会直接送到 handler——它先取消父协程，然后**以父协程失败的形式**冒出来。

② 这一组里父协程后面的 `println` 始终没打印，说明父协程确实被子协程的失败连坐取消了。handler 最后收到的"子协程的错"，其实是父协程取消时携带的原始异常。

④ 说明了另一件事：**离异常最近的那个 handler 生效，外层的不参与**。

### 那 handler 什么时候真的收不到

两种情况。

**第一种：你在协程内部自己接住了。** 接住了就不算"未捕获"，自然没有 handler 的事。

**第二种：你用了 `async` + `await`。** 异常会在 `await` 那一行重新抛给你，压根不会往上冒。

```kotlin title="AsyncAwait.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    val handler = CoroutineExceptionHandler { _, e -> println("handler 收到: ${e.message}") }
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default + handler)

    val deferred = scope.async { throw IllegalStateException("异步的错") }
    try {
        deferred.await()
    } catch (e: Exception) {
        println("await 处接住了: ${e::class.simpleName}: ${e.message}")
    }
    delay(200)
    scope.cancel()
}
```

输出只有一行：

```text
await 处接住了: IllegalStateException: 异步的错
```

handler 一个字都没收到。

所以 handler 的定位其实很窄：**它是"没人管的根协程"的最后一道兜底**，不是全局异常捕获器。

## launch 和 coroutineScope 的异常不是一回事

这是我觉得整块拼图里最被低估的一块。

同样是想接住子协程的异常，换个容器，拿到的东西完全不一样。

```kotlin title="LaunchVsCoroutineScope.kt"
import kotlinx.coroutines.*

private fun banner(s: String) { println(); println("========== $s ==========") }

fun main() = runBlocking {
    banner("① launch 里面包一层 launch")
    CoroutineScope(SupervisorJob() + Dispatchers.Default).launch {
        try {
            launch { throw IllegalStateException("子协程的错") }
            delay(500)
            println("   父协程跑到了后面")
        } catch (e: Exception) {
            println("   父协程 catch 到: ${e::class.simpleName}: ${e.message}")
        }
    }
    delay(400)

    banner("② coroutineScope 里面包一层 launch")
    CoroutineScope(SupervisorJob() + Dispatchers.Default).launch {
        try {
            coroutineScope {
                launch { throw IllegalStateException("子协程的错") }
            }
        } catch (e: Exception) {
            println("   父协程 catch 到: ${e::class.simpleName}: ${e.message}")
        }
    }
    delay(400)
}
```

实测输出：

```text
========== ① launch 里面包一层 launch ==========
   父协程 catch 到: JobCancellationException: StandaloneCoroutine is cancelling

========== ② coroutineScope 里面包一层 launch ==========
   父协程 catch 到: IllegalStateException: 子协程的错
```

同一个异常，两个完全不同的结果。

① 里，原始的 `IllegalStateException("子协程的错")` **丢掉了**。父协程的 `catch (e: Exception)` 抓到的是 `JobCancellationException`——因为子协程失败时干的第一件事是取消父，父被取消，于是抛出取消异常。原始异常去哪了？它作为"未处理异常"直接打到了线程的默认处理器里（控制台那一大坨 stack trace）。

② 里，`coroutineScope` 会等所有子协程跑完，并且**把子协程的原始异常原样抛给外层**。所以 catch 到的是真正的 `IllegalStateException`。

差别就一句话：

- `launch` 是"发射后不管"——子协程失败 = 取消父，异常走**取消**这条路
- `coroutineScope` 是"等所有人到齐"——子协程失败 = 原始异常直接抛出

所以如果你要接住子协程的异常并且拿到原始信息，`coroutineScope` 是对的选择：

```kotlin
try {
    coroutineScope {
        launch { doSomething() }
    }
} catch (e: Exception) {
    handle(e)      // 这里拿到的是原始异常
}
```

顺带说一句，`coroutineScope` 里的子协程失败还会**取消所有兄弟**。这是它的语义——要么都成功，要么一起失败。

## 那么异常该在哪一层处理

拿这个决策表照着抄：

| 情况 | 在哪接 | 用什么 |
| --- | --- | --- |
| 能就地处理（重试、降级、忽略） | 协程内部 | `try/catch` |
| 需要让整块工作失败并拿到原始异常 | `coroutineScope` 外层 | `try/catch` |
| 多个互不相关的子任务，一个失败别连坐别的 | `supervisorScope` | 每个子协程自己 `try/catch` |
| 根协程的最终兜底（崩溃上报） | `CoroutineExceptionHandler` | 装在 scope 上 |

有几条容易踩的规矩：

**第一，`catch (e: Exception)` 写在协程外面是接不到子协程的错的。** 上一篇讲过原因，这里再强调一次：异常发生在另一个协程里，抛出时父作用域已经被取消了。

**第二，别把 `CoroutineExceptionHandler` 当成万能兜底。** 它只处理根协程，而且离异常最近的那个生效。你给每个业务模块都装一个，实际效果取决于你把它挂在哪儿。

**第三，库代码不要吞异常。** 你封装一个 `suspend fun loadUser(): User`，里面 catch 掉所有异常返回默认值，调用方永远不会知道出事了。要么把异常抛出去，要么用 `Result` 明确表达"这次失败了"。

## 什么时候用 Result 包装

`Result<T>` 不是万能药，它解决的是一个具体问题：**这个操作"失败"是不是一种正常结果**。

```kotlin title="ResultWrapper.kt"
import kotlinx.coroutines.*

suspend fun fetchProfile(id: String): Result<Profile> =
    try {
        Result.success(api.loadProfile(id))
    } catch (e: CancellationException) {
        throw e                              // 取消照旧往上抛
    } catch (e: Exception) {
        Result.failure(e)
    }
```

判断标准很简单：**调用方需不需要区分"失败"和"取消"**。

- 需要区分 → `Result<T>`
- 不需要，失败就是失败 → 直接抛异常

网络请求返回 `Result`，因为"服务端 500"是一个正常但需要处理的业务结果。而"读取本地配置失败"通常直接抛就行。

不管用哪种，**取消异常都必须原样重抛**——这在上一篇讲过，是同一条铁律。

## 最后

异常处理这件事，没有一个 API 能全包。真正要做的是**想清楚这个错由谁负责**：能兜住的当场兜住，需要汇总的往上收，剩下的交给 handler。

最容易踩的坑就一个：在 `launch` 里等子协程，然后指望外层 `catch` 拿到原始异常。拿到的是 `JobCancellationException`，原始信息全没了。改用 `coroutineScope` 就对了。

---

下一篇讲 `withContext`。它是协程里最常用的一个函数，但"它到底在做什么"很少有人说得清楚——尤其是一个反直觉的事实：它在纯 JVM 上根本不会换线程。
