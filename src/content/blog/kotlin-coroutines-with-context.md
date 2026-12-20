---
title: "withContext：换的是上下文，不是线程"
description: "withContext 是协程里最常用的函数，但它到底在做什么很少有人说得清。讲清它和 launch 的本质区别、纯 JVM 上它根本不换线程的事实，以及里面挂起代码取消不掉的坑。"
pubDate: 2026-12-20T12:00:00
category: Kotlin
tags: ['Kotlin', '协程', 'withContext', 'Dispatcher', '线程']
series: Kotlin 协程大白话
---

先看两段代码。它们看起来在做同一件事，其实完全不是。

```kotlin title="TwoWays.kt"
import kotlinx.coroutines.*

// A：并发，立即返回
fun parallel() {
    launch(Dispatchers.IO) {
        doSomething()
    }
    println("这行马上就打印")
}

// B：串行，等它做完
fun serial() {
    withContext(Dispatchers.IO) {
        doSomething()
    }
    println("这行要等 doSomething 跑完才打印")
}
```

`launch` 是发射后不管，`withContext` 是**换过去干活，干完再回来**。

这个区别比"线程"重要得多。

## 它到底是串行的

```kotlin title="WithContextIsSerial.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    var order = ""
    val t0 = System.currentTimeMillis()

    withContext(Dispatchers.IO) {
        order += "A"
        delay(100)
        order += "C"
    }
    order += "B"

    println("执行顺序: $order   耗时 ${System.currentTimeMillis() - t0}ms")
}
```

输出：

```text
执行顺序: ACB   耗时 104ms
```

（毫秒数每次跑会有出入，下同。这里要看的是顺序。）

`ACB`。不是 `ABC`，也不是并发。

`withContext` 有两个性质合在一起构成了这个结果：

1. 它是**串行**的——块里的代码和块外的代码按顺序执行
2. 它是**等待**的——外面的代码要等块执行完才继续

第 2 点尤其重要。它意味着 `withContext` 在概念上更接近"函数调用"而不是"启动一个任务"。

```kotlin
// 这两个写法在"什么时候执行完"上是等价的
withContext(Dispatchers.IO) { load() }   // 等 load 跑完
val x = load()                          // 等 load 跑完
```

区别只在于 `withContext` 额外换了一套上下文（协程名、调度器、异常处理方式等）。

### 那它和 launch 到底差在哪

同样是"去 IO 线程干个活"，两种写法什么时候用哪个？

| | `launch(Dispatchers.IO)` | `withContext(Dispatchers.IO)` |
| --- | --- | --- |
| 返回后 | 立刻返回，任务在后台跑 | 等任务跑完 |
| 异常 | 走协程树的异常传播 | 从块里直接抛出来 |
| 结果 | 拿不到（要结果得用 `async`） | 块里的 `return` 就是结果 |
| 典型用途 | 并行做几件互不相关的事 | 只是一段代码需要换个上下文 |

一句话：**要并发用 `launch`，只是"换个地方执行"用 `withContext`。**

```kotlin title="ParallelVsSerial.kt"
import kotlinx.coroutines.*

suspend fun loadUser(): String { delay(100); return "用户" }
suspend fun loadOrders(): String { delay(100); return "订单" }

fun main() = runBlocking {
    // 并发：两个请求同时发
    val t0 = System.currentTimeMillis()
    val a = async { loadUser() }
    val b = async { loadOrders() }
    println("并发结果: ${a.await()} + ${b.await()}   耗时 ${System.currentTimeMillis() - t0}ms")

    // 串行：必须一个接一个
    val t1 = System.currentTimeMillis()
    val c = withContext(Dispatchers.IO) { loadUser() }
    val d = withContext(Dispatchers.IO) { loadOrders() }
    println("串行结果: $c + $d   耗时 ${System.currentTimeMillis() - t1}ms")
}
```

输出：

```text
并发结果: 用户 + 订单   耗时 107ms
串行结果: 用户 + 订单   耗时 215ms
```

两个请求各要 100ms。并发一起发，**一百零几毫秒**完事；串行一个接一个，**两百多毫秒**完事。差不多是两倍。

用 `withContext` 去"并发"是做不到的——它就是会等。

## 它在纯 JVM 上根本不换线程

这条是我写这篇的原因。

`Dispatchers.IO` 和 `Dispatchers.Default` 在 Android 上是两个独立的线程池（IO 线程数可以到 64，Default 是 CPU 核数）。但在**纯 JVM** 上，`Dispatchers.IO` 和 `Dispatchers.Default` 共用同一个线程池。

```kotlin title="IoVsDefault.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    val ioNames = LinkedHashSet<String>()
    val defaultNames = LinkedHashSet<String>()

    repeat(8) {
        withContext(Dispatchers.IO) { ioNames += Thread.currentThread().name }
        withContext(Dispatchers.Default) { defaultNames += Thread.currentThread().name }
    }

    println("IO 线程名      : $ioNames")
    println("Default 线程名 : $defaultNames")
    println("两者有交集吗？ ${ioNames.any { it in defaultNames }}")
}
```

输出：

```text
IO 线程名      : [DefaultDispatcher-worker-1]
Default 线程名 : [DefaultDispatcher-worker-1]
两者有交集吗？ true
```

线程名里明明白白写着 `DefaultDispatcher`。

所以你在纯 JVM 上写 `withContext(Dispatchers.IO)`，**线程没换，只是上下文里的调度器标记换了**。真正生效的是 Android 那边。

这带来一个实际影响：在纯 JVM 上，`Dispatchers.IO` 并不会让 IO 操作跑得更快，因为它和 Default 跑在同一个池子里。IO 池的意义是"Android 上给阻塞操作留够线程，别把 CPU 池占满了"。

顺带说，这跟第 03 篇讲的 Dispatcher 是一回事——当时提过一句，这里有实测了。

## 切换本身很便宜

有人担心 `withContext` 每次都要切换线程，开销大。实测一下：

```kotlin title="WithContextOverhead.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    val t0 = System.currentTimeMillis()
    repeat(1000) { withContext(Dispatchers.IO) { } }
    println("空切 1000 次: ${System.currentTimeMillis() - t0}ms")

    val t1 = System.currentTimeMillis()
    repeat(1000) { withContext(Dispatchers.IO) { delay(1) } }
    println("切 1000 次且各挂起 1ms: ${System.currentTimeMillis() - t1}ms")

    val t2 = System.currentTimeMillis()
    withContext(Dispatchers.IO) {
        withContext(Dispatchers.Default) {
            withContext(Dispatchers.IO) { }
        }
    }
    println("嵌套三层: ${System.currentTimeMillis() - t2}ms")
}
```

输出：

```text
空切 1000 次: 27ms
切 1000 次且各挂起 1ms: 1567ms
嵌套三层: 3ms
```

空切 1000 次**二十几毫秒**，**一次切换不到 0.03 毫秒**。这个开销在真实业务里可以忽略。

第二行才是重点：1000 次切换只花 27ms，加上 1000 次 `delay(1)` 就变成 1567ms。多出来的 1.5 秒是 `delay` 本身的等待，不是切换的锅。

所以"切换很贵"这个印象，多半是被别的开销带偏了。

## 异常从块里直接抛

```kotlin title="ExceptionFromWithContext.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    try {
        withContext(Dispatchers.IO) {
            throw IllegalStateException("块里的错")
        }
    } catch (e: Exception) {
        println("直接接住了: ${e::class.simpleName}: ${e.message}")
    }
}
```

输出：

```text
直接接住了: IllegalStateException: 块里的错
```

不需要额外的机制，异常就是普通的函数返回。`withContext` 块在语义上接近一次函数调用，异常自然也像函数调用那样往外抛。

## 但里面的阻塞代码照样停不下来

上一篇讲过取消，今天要补的是 `withContext` 版本。

```kotlin title="BlockingInsideWithContext.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    val job = launch(Dispatchers.Default) {
        try {
            withContext(Dispatchers.IO) {
                Thread.sleep(500)
                println("阻塞跑完了")
            }
        } finally {
            println("finally 执行了")
        }
    }

    delay(50)
    val t0 = System.currentTimeMillis()
    job.cancelAndJoin()
    println("取消后 join 耗时 ${System.currentTimeMillis() - t0}ms")
}
```

输出：

```text
阻塞跑完了
finally 执行了
取消后 join 耗时 463ms
```

`cancel()` 发出去了，但 `Thread.sleep(500)` 跑满了才结束——**455ms 里这个协程完全不知道自己该停**。

`withContext` 换的是上下文，不是执行模型。进了 `Dispatchers.IO` 之后你写的是普通阻塞代码，协程就管不着它了。

想在 `withContext` 里做真正能取消的 IO，用挂起版本的 API（Ktor、OkHttp 的 `suspend` 扩展、或者 `java.nio` 的异步接口）。实在只有阻塞版本，就包 `runInterruptible`：

```kotlin
withContext(Dispatchers.IO) {
    runInterruptible { legacyBlockingIo() }
}
```

## 清理的时候怎么写

上一篇说过 `NonCancellable`，它和 `withContext` 是天生的一对——`NonCancellable` 本身就是一种特殊的上下文。

```kotlin title="NonCancellableWithContext.kt"
import kotlinx.coroutines.*

fun main() = runBlocking {
    var cleaned = false
    val job = launch {
        try {
            delay(1000)
        } finally {
            withContext(NonCancellable) {
                withContext(Dispatchers.IO) {   // 清理也可以换个线程
                    delay(50)
                    cleaned = true
                }
            }
        }
    }

    delay(30)
    job.cancelAndJoin()
    println("清理完成了吗？$cleaned")
}
```

输出：

```text
清理完成了吗？ true
```

嵌套两层是可以的，`NonCancellable` 管"别取消我"，`Dispatchers.IO` 管"去哪干"。两个职责分开写，比揉在一个块里清楚。

## 最后

`withContext` 这个函数名有点误导人——它听起来像"换个线程跑一下"，实际上它做的是"**换一套上下文，串行地执行这段代码，等它结束**"。

真正需要记住的：

**它是串行且等待的。** 想并发用 `launch` / `async`，别用 `withContext` 硬凑。

**它在纯 JVM 上不换线程。** `Dispatchers.IO` 和 `Default` 共用一个池子，这是 Android 特有的。

**它里面的阻塞代码依然取消不掉。** 换上下文不等于换执行模型。

下一篇讲 Flow。它是另一个容易被误解的 API——很多人以为它就是"异步的 List"，其实它解决的是"值会一个一个来"这件事。
