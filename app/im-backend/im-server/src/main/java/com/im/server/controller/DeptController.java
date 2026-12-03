package com.im.server.controller;

import com.im.common.dto.DeptVO;
import com.im.common.entity.SysDept;
import com.im.common.result.Result;
import com.im.server.service.DeptService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 部门只读控制器。
 * <p>
 * 仅提供部门树查询与部门详情查询接口（URL 前缀为 {@code /api/depts}）；
 * 部门增删改操作统一由管理员接口 {@code /api/admin/depts}（{@link AdminDeptController}）承接。
 * </p>
 */
@RestController
@RequestMapping("/api/depts")
public class DeptController {

    @Autowired
    private DeptService deptService;

    /**
     * 查询部门树。
     *
     * @return 部门树列表
     */
    @GetMapping("/tree")
    public Result<List<DeptVO>> getTree() {
        return Result.success(deptService.getTree());
    }

    /**
     * 查询部门详情。
     *
     * @param id 部门 ID
     * @return 部门信息
     */
    @GetMapping("/{id}")
    public Result<SysDept> getById(@PathVariable Long id) {
        return Result.success(deptService.getById(id));
    }
}
